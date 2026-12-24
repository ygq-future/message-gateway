import { createHash, randomUUID } from 'node:crypto';
import {
  canonicalEventSchema,
  createSilentLogger,
  decryptStoredProxyUrl,
  type CanonicalEvent,
  type MailBodyHashes,
  type ServiceLogger,
} from '@mg/shared';
import { and, eq } from 'drizzle-orm';
import { MAIL_DIAGNOSTICS_LIMITS, MAIL_POLLER_DEFAULTS } from '../defaults';
import type { AccountWatch } from './scheduler';
import { mailAccountProxyAad, parseFoldersJson } from '../accounts';
import {
  mailAccounts,
  mailboxCursors,
  pollLogs,
  pushOutbox,
  type MailAccountRow,
  type MailCollectorDbHandle,
  type PushOutboxRow,
} from '../db';
import { TaskError, TaskWorker } from '@mg/shared/task-worker';
import type { ParseRequest, ParsedMailSummary } from './parser';
import { readAccountSecret } from './probe';
import { getStoredGlobalMailProxyUrl, resolveMailProxyUrl } from '../proxy';
import { POLL_LOG_STATUSES, type FirstSyncPolicy, type PollLogStatus } from '@mg/shared/contracts';
import {
  ImapConnectionError,
  type MailAttachmentSummary,
  type MailConnection,
  type MailConnectionFactory,
  type RawMailMessage,
} from './types';

export { POLL_LOG_STATUSES, type FirstSyncPolicy, type PollLogStatus };

function buildMailIdempotencyKey(
  accountId: string,
  message: RawMailMessage,
  messageId: string | null,
): string {
  const emailId = message.emailId?.trim();
  const kind = emailId ? 'server' : messageId ? 'message' : 'source';
  const digest = createHash('sha256')
    .update(emailId || messageId || message.source)
    .digest('hex');
  return `mail:${accountId}:${kind}:${digest}`;
}

export class AccountNotFoundError extends Error {
  constructor(accountId: string) {
    super(`Mail account "${accountId}" not found`);
    this.name = 'AccountNotFoundError';
  }
}

export class AccountDisabledError extends Error {
  constructor(accountId: string) {
    super(`Mail account "${accountId}" is disabled`);
    this.name = 'AccountDisabledError';
  }
}

export type MailReplayErrorCode = 'message_not_found' | 'uidvalidity_mismatch';

export class MailReplayError extends Error {
  readonly code: MailReplayErrorCode;

  constructor(code: MailReplayErrorCode, message: string) {
    super(message);
    this.name = 'MailReplayError';
    this.code = code;
  }
}

export interface ReplayMailMessageInput {
  accountId: string;
  folder: string;
  uid: number;
  uidValidity?: number;
  sourceEventId?: string;
}

export interface ReplayMailMessageResult {
  event: CanonicalEvent;
  job: PushOutboxRow;
}

export interface FolderPollResult {
  folder: string;
  status: PollLogStatus;
  fetchedCount: number;
  emittedCount: number;
  durationMs: number;
  error?: string;
  errorCode?: string | null;
}

export interface PollAccountResult {
  accountId: string;
  folders: FolderPollResult[];
  fetchedCount: number;
  emittedCount: number;
}

export interface MailPollerOptions {
  db: MailCollectorDbHandle;
  encryptKey: string;
  imapFactory: MailConnectionFactory;
  now?: () => number;
  logger?: ServiceLogger;
  maxPollLogs?: number;
  onPollLog?: (accountId: string) => void;
}

/** Retain only the newest `maxRows` rows in `poll_logs`. */
export function prunePollLogs(
  db: MailCollectorDbHandle,
  maxRows: number = MAIL_POLLER_DEFAULTS.maxPollLogs,
): number {
  const keep = Math.max(0, Math.floor(maxRows));
  const result = db.client
    .query(
      `DELETE FROM poll_logs WHERE id NOT IN (
        SELECT id FROM poll_logs ORDER BY started_at DESC, id DESC LIMIT ?
      )`,
    )
    .run(keep);
  return result.changes;
}

interface IngestContext {
  account: MailAccountRow;
  folder: string;
  uidValidity: number;
  nowMs: number;
}

function toIsoDate(value: Date | null, fallbackMs: number): string {
  if (value && !Number.isNaN(value.getTime())) return value.toISOString();
  return new Date(fallbackMs).toISOString();
}

function errorMessage(err: unknown): string {
  const max = MAIL_DIAGNOSTICS_LIMITS.errorMessageMaxChars;
  if (err instanceof Error) return err.message.replace(/\s+/g, ' ').trim().slice(0, max);
  return String(err).slice(0, max);
}

function failureCode(err: unknown): string | null {
  return err instanceof ImapConnectionError ? err.code : null;
}

/**
 * Polls IMAP mailboxes, advances persistent `(account, folder)` UID cursors, and enqueues
 * deterministic `CanonicalEvent v1` rows into `push_outbox` for Hub delivery.
 */
export class MailPoller {
  private readonly db: MailCollectorDbHandle;
  private readonly encryptKey: string;
  private readonly imapFactory: MailConnectionFactory;
  private readonly now: () => number;
  private readonly logger: ServiceLogger;
  private readonly maxPollLogs: number;
  private readonly onPollLog: ((accountId: string) => void) | undefined;
  private readonly active = new Map<string, Promise<void>>();

  constructor(options: MailPollerOptions) {
    this.db = options.db;
    this.encryptKey = options.encryptKey;
    this.imapFactory = options.imapFactory;
    this.now = options.now ?? (() => Date.now());
    this.logger = options.logger ?? createSilentLogger('mail-collector');
    this.maxPollLogs = options.maxPollLogs ?? MAIL_POLLER_DEFAULTS.maxPollLogs;
    this.onPollLog = options.onPollLog;
  }

  async pollAccount(
    accountId: string,
    options?: { folders?: readonly string[]; watch?: AccountWatch },
  ): Promise<PollAccountResult> {
    // Manual requests and EXISTS notifications must never race the same UID cursor.
    const previous = this.active.get(accountId);
    const done = Promise.withResolvers<void>();
    this.active.set(accountId, done.promise);
    try {
      if (previous) await previous;
      options?.watch?.signal.throwIfAborted();
      return await this.collect(accountId, options?.folders, options?.watch);
    } finally {
      if (this.active.get(accountId) === done.promise) this.active.delete(accountId);
      done.resolve();
    }
  }

  /**
   * Re-fetches and re-parses a single IMAP message by `(accountId, folder, uid)` over a transient
   * read-only connection, enqueuing a fresh `push_outbox` record without mutating `mailbox_cursors`.
   */
  async replayMessage(input: ReplayMailMessageInput): Promise<ReplayMailMessageResult> {
    const account = this.db.db
      .select()
      .from(mailAccounts)
      .where(eq(mailAccounts.id, input.accountId))
      .get();
    if (!account) throw new AccountNotFoundError(input.accountId);
    if (account.authType !== 'password') {
      throw new ImapConnectionError(
        'OAuth2 mailbox authorization is reserved for Phase 2',
        'unsupported_auth',
      );
    }

    const connection = await this.connect(account);
    let rawMessage: RawMailMessage | undefined;
    let uidValidity: number;
    try {
      const state = await connection.openFolder(input.folder);
      uidValidity = state.uidValidity;
      if (input.uidValidity !== undefined && state.uidValidity !== input.uidValidity) {
        throw new MailReplayError(
          'uidvalidity_mismatch',
          `Folder "${input.folder}" UIDVALIDITY changed (expected ${input.uidValidity}, got ${state.uidValidity})`,
        );
      }
      const fetched = await connection.fetchRange(input.folder, input.uid, input.uid);
      rawMessage = fetched.find((msg) => msg.uid === input.uid);
    } finally {
      await connection.close();
    }

    if (!rawMessage) {
      throw new MailReplayError(
        'message_not_found',
        `Message UID ${input.uid} was not found in folder "${input.folder}"`,
      );
    }

    const nowMs = this.now();
    const [baseEvent] = await this.buildEvents(
      { account, folder: input.folder, uidValidity, nowMs },
      [rawMessage],
    );
    if (!baseEvent) {
      throw new MailReplayError(
        'message_not_found',
        `Message UID ${input.uid} could not be built for replay`,
      );
    }

    const replayedEvent = canonicalEventSchema.parse({
      ...baseEvent,
      idempotencyKey: `${baseEvent.idempotencyKey}:replay:${randomUUID()}`,
      metadata: {
        ...baseEvent.metadata,
        replay: true,
        ...(input.sourceEventId ? { replayedFromEventId: input.sourceEventId } : {}),
      },
    });

    const nowIso = new Date(nowMs).toISOString();
    const job = this.db.db
      .insert(pushOutbox)
      .values({
        id: randomUUID(),
        eventId: replayedEvent.eventId,
        idempotencyKey: replayedEvent.idempotencyKey,
        sourceKey: replayedEvent.sourceKey,
        payloadJson: JSON.stringify(replayedEvent),
        status: 'pending',
        attemptCount: 0,
        nextAttemptAt: nowMs,
        lastError: null,
        lastStatusCode: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        deliveredAt: null,
      })
      .returning()
      .get();

    this.logger.info('poller', 'Enqueued IMAP message replay', {
      accountId: account.id,
      folder: input.folder,
      uid: input.uid,
      eventId: replayedEvent.eventId,
      outboxId: job.id,
      ...(input.sourceEventId ? { sourceEventId: input.sourceEventId } : {}),
    });

    return { event: replayedEvent, job };
  }

  private async collect(
    accountId: string,
    folders?: readonly string[],
    watch?: AccountWatch,
  ): Promise<PollAccountResult> {
    const account = this.db.db
      .select()
      .from(mailAccounts)
      .where(eq(mailAccounts.id, accountId))
      .get();
    if (!account) throw new AccountNotFoundError(accountId);
    if (!account.enabled) throw new AccountDisabledError(accountId);
    if (account.authType !== 'password') {
      throw new ImapConnectionError(
        'OAuth2 mailbox authorization is reserved for Phase 2',
        'unsupported_auth',
      );
    }

    const selectedFolders = new Set(
      folders?.length ? folders : parseFoldersJson(account.foldersJson),
    );
    if (watch) await watch.prepare(selectedFolders);
    const startedAtMs = this.now();
    const results: FolderPollResult[] = [];
    let transient: MailConnection | undefined;
    try {
      for (const folder of selectedFolders) {
        watch?.signal.throwIfAborted();
        const existing = watch?.get(folder);
        const connection = existing ?? (transient ??= await this.connect(account));
        watch?.signal.throwIfAborted();
        const result = await this.pollFolder(connection, account, folder, watch?.signal);
        results.push(result);
        if (result.status === 'error') {
          if (existing) await watch?.discard(folder, existing);
        } else if (!existing && watch?.retain(folder, connection)) {
          transient = undefined;
        }
      }
    } catch (err) {
      if (!watch?.signal.aborted) this.recordAccountFailure(account, err);
      throw err;
    } finally {
      await transient?.close();
    }
    watch?.signal.throwIfAborted();

    const failed = results.filter((result) => result.status === 'error');
    this.db.db
      .update(mailAccounts)
      .set({
        lastPolledAt: new Date(startedAtMs).toISOString(),
        lastPollStatus: failed.length === 0 ? 'success' : 'error',
        lastError: failed.length === 0 ? null : (failed[0]?.error ?? 'Poll failed'),
        lastErrorCode: failed.length === 0 ? null : (failed[0]?.errorCode ?? null),
        updatedAt: new Date(this.now()).toISOString(),
      })
      .where(eq(mailAccounts.id, account.id))
      .run();

    return {
      accountId: account.id,
      folders: results,
      fetchedCount: results.reduce((sum, result) => sum + result.fetchedCount, 0),
      emittedCount: results.reduce((sum, result) => sum + result.emittedCount, 0),
    };
  }

  private connect(account: MailAccountRow): Promise<MailConnection> {
    return this.imapFactory.connect({
      host: account.imapHost,
      port: account.imapPort,
      secure: account.imapSecure,
      username: account.username,
      password: readAccountSecret(
        account.secretEnc,
        account.id,
        this.encryptKey,
        account.providerPreset,
      ),
      proxyUrl: resolveMailProxyUrl(
        account.proxyMode,
        decryptStoredProxyUrl(account.proxyUrl, this.encryptKey, mailAccountProxyAad(account.id)),
        getStoredGlobalMailProxyUrl(this.db, this.encryptKey),
      ),
    });
  }

  private recordAccountFailure(account: MailAccountRow, err: unknown): void {
    const nowIso = new Date(this.now()).toISOString();
    this.db.db
      .update(mailAccounts)
      .set({
        lastPolledAt: nowIso,
        lastPollStatus: 'error',
        lastError: errorMessage(err),
        lastErrorCode: failureCode(err),
        updatedAt: nowIso,
      })
      .where(eq(mailAccounts.id, account.id))
      .run();
    this.logger.warn('poller', 'IMAP connection failed', {
      accountId: account.id,
      error: err,
    });
  }

  private async pollFolder(
    connection: MailConnection,
    account: MailAccountRow,
    folder: string,
    signal?: AbortSignal,
  ): Promise<FolderPollResult> {
    const startedMs = this.now();
    try {
      const state = await connection.openFolder(folder);
      signal?.throwIfAborted();
      const cursor = this.db.db
        .select()
        .from(mailboxCursors)
        .where(and(eq(mailboxCursors.accountId, account.id), eq(mailboxCursors.folder, folder)))
        .get();

      if (!cursor) {
        return await this.runBaseline(
          connection,
          account,
          folder,
          state.uidNext,
          state.uidValidity,
          startedMs,
          signal,
        );
      }

      if (cursor.uidValidity !== state.uidValidity) {
        const nowIso = new Date(this.now()).toISOString();
        const baselineUid = Math.max(0, state.uidNext - 1);
        this.db.db
          .update(mailboxCursors)
          .set({ uidValidity: state.uidValidity, lastUid: baselineUid, updatedAt: nowIso })
          .where(eq(mailboxCursors.id, cursor.id))
          .run();
        const durationMs = Math.max(0, this.now() - startedMs);
        this.writePollLog(account.id, folder, {
          status: 'uidvalidity_reset',
          fetchedCount: 0,
          emittedCount: 0,
          durationMs,
          error: null,
          startedMs,
        });
        this.logger.warn('poller', 'UIDVALIDITY changed; baseline reset', {
          accountId: account.id,
          folder,
          previousUidValidity: cursor.uidValidity,
          uidValidity: state.uidValidity,
        });
        return {
          folder,
          status: 'uidvalidity_reset',
          fetchedCount: 0,
          emittedCount: 0,
          durationMs,
        };
      }

      const fromUid = cursor.lastUid + 1;
      const toUid = state.uidNext - 1;
      const messages = toUid >= fromUid ? await connection.fetchRange(folder, fromUid, toUid) : [];
      const nowMs = this.now();
      const events = await this.buildEvents(
        { account, folder, uidValidity: state.uidValidity, nowMs },
        messages,
      );
      signal?.throwIfAborted();
      const emittedCount = this.persistMessages(
        account.id,
        folder,
        state.uidValidity,
        events,
        Math.max(cursor.lastUid, toUid),
        nowMs,
        'update',
      );
      const durationMs = Math.max(0, this.now() - startedMs);
      this.writePollLog(account.id, folder, {
        status: 'success',
        fetchedCount: messages.length,
        emittedCount,
        durationMs,
        error: null,
        startedMs,
      });
      return {
        folder,
        status: 'success',
        fetchedCount: messages.length,
        emittedCount,
        durationMs,
      };
    } catch (err) {
      signal?.throwIfAborted();
      const durationMs = Math.max(0, this.now() - startedMs);
      const message = errorMessage(err);
      const code = failureCode(err);
      this.writePollLog(account.id, folder, {
        status: 'error',
        fetchedCount: 0,
        emittedCount: 0,
        durationMs,
        error: message,
        errorCode: code,
        startedMs,
      });
      this.logger.error('poller', 'Folder poll failed', {
        accountId: account.id,
        folder,
        error: err,
      });
      return {
        folder,
        status: 'error',
        fetchedCount: 0,
        emittedCount: 0,
        durationMs,
        error: message,
        errorCode: code,
      };
    }
  }

  private async runBaseline(
    connection: MailConnection,
    account: MailAccountRow,
    folder: string,
    uidNext: number,
    uidValidity: number,
    startedMs: number,
    signal?: AbortSignal,
  ): Promise<FolderPollResult> {
    const baselineUid = Math.max(0, uidNext - 1);
    let messages: RawMailMessage[] = [];
    if (account.firstSyncPolicy === 'latest_n' && baselineUid > 0) {
      const fromUid = Math.max(1, uidNext - account.latestN);
      messages = await connection.fetchRange(folder, fromUid, baselineUid);
    }
    const nowMs = this.now();
    const events = await this.buildEvents({ account, folder, uidValidity, nowMs }, messages);
    signal?.throwIfAborted();
    const emittedCount = this.persistMessages(
      account.id,
      folder,
      uidValidity,
      events,
      Math.max(baselineUid, ...messages.map((message) => message.uid), 0),
      nowMs,
      'insert',
    );
    const durationMs = Math.max(0, this.now() - startedMs);
    this.writePollLog(account.id, folder, {
      status: 'baseline',
      fetchedCount: messages.length,
      emittedCount,
      durationMs,
      error: null,
      startedMs,
    });
    this.logger.info('poller', 'Folder baseline established', {
      accountId: account.id,
      folder,
      policy: account.firstSyncPolicy,
      lastUid: baselineUid,
      emittedCount,
    });
    return {
      folder,
      status: 'baseline',
      fetchedCount: messages.length,
      emittedCount,
      durationMs,
    };
  }

  private async buildEvents(
    context: IngestContext,
    messages: readonly RawMailMessage[],
  ): Promise<CanonicalEvent[]> {
    if (!messages.length) return [];
    const events: CanonicalEvent[] = [];
    const parserPath = Bun.isStandaloneExecutable
      ? './mail/imap/parser.ts'
      : import.meta.url.endsWith('.js')
        ? './mail/imap/parser.js'
        : './parser.ts';
    const parser = new TaskWorker<ParseRequest, ParsedMailSummary>(
      new URL(parserPath, import.meta.url),
    );
    try {
      for (const message of messages) {
        events.push(await this.buildEvent(context, message, parser));
      }
      return events;
    } finally {
      await parser.close();
    }
  }

  private async buildEvent(
    context: IngestContext,
    message: RawMailMessage,
    parser: TaskWorker<ParseRequest, ParsedMailSummary>,
  ): Promise<CanonicalEvent> {
    const env = message.envelope;
    let subject = env?.subject ?? '';
    let body = { content: '', truncated: false, originalLength: 0 };
    let fromName: string | null = env?.fromName ?? null;
    let fromAddress: string | null = env?.fromAddress ?? null;
    let toName: string | null = env?.toName ?? null;
    let toAddress: string | null = env?.toAddress ?? null;
    let parsedDate: Date | null = env?.date ?? null;
    let messageId: string | null = env?.messageId ?? null;
    let attachments: readonly MailAttachmentSummary[] = message.attachments ?? [];
    let attachmentCount = message.attachmentCount ?? attachments.length;
    let parseError: string | null = null;
    let bodyHashes: MailBodyHashes | null = null;

    if (message.oversized) {
      body = { content: '', truncated: true, originalLength: message.size ?? 0 };
      parseError = 'Message exceeds maximum fetch size limit; skipped raw body download';
      this.logger.warn('poller', 'Skipped oversized IMAP message body', {
        accountId: context.account.id,
        folder: context.folder,
        uid: message.uid,
        size: message.size,
      });
    } else if (message.source.byteLength > 0) {
      try {
        const parsed = await parser.run({
          source: message.source,
          maxChars: context.account.bodyMaxChars,
        });
        if (!subject && parsed.subject) subject = parsed.subject;
        body = parsed.body;
        fromName ??= parsed.fromName;
        fromAddress ??= parsed.fromAddress;
        toName ??= parsed.toName;
        toAddress ??= parsed.toAddress;
        parsedDate ??= parsed.date;
        messageId ??= parsed.messageId;
        if (message.attachments === undefined) {
          attachments = parsed.attachments;
          attachmentCount = parsed.attachmentCount;
        }
        bodyHashes = parsed.bodyHashes;
      } catch (err) {
        // Infrastructure failures leave the cursor in place so the next poll retries the batch.
        if (!(err instanceof TaskError)) throw err;
        parseError = errorMessage(err);
        this.logger.warn('poller', 'Mail body parse failed; enqueueing metadata-only event', {
          accountId: context.account.id,
          folder: context.folder,
          uid: message.uid,
          error: err,
        });
      }
    }

    const sender: { name?: string; address?: string } = {};
    if (fromName) sender.name = fromName;
    if (fromAddress) sender.address = fromAddress;

    const metadata: Record<string, unknown> = {
      accountId: context.account.id,
      accountName: context.account.name,
      accountAddress: context.account.emailAddress,
      folder: context.folder,
      recipientName: toName,
      recipientAddress: toAddress,
      uid: message.uid,
      uidValidity: context.uidValidity,
      messageId,
      attachmentCount,
      ...(attachments.length > 0 ? { attachments } : {}),
      size: message.size,
      truncated: body.truncated,
      originalLength: body.originalLength,
      parseError,
    };
    if (bodyHashes && Object.keys(bodyHashes).length > 0) metadata.bodyHashes = bodyHashes;

    return canonicalEventSchema.parse({
      schemaVersion: 1,
      eventId: randomUUID(),
      idempotencyKey: buildMailIdempotencyKey(context.account.id, message, messageId),
      sourceType: 'email',
      sourceKey: context.account.hubSourceKey,
      occurredAt: toIsoDate(message.internalDate ?? parsedDate, context.nowMs),
      receivedAt: new Date(context.nowMs).toISOString(),
      sender,
      title: subject.length > 0 ? subject : '(no subject)',
      content: body.content,
      tags: ['email', context.account.providerPreset],
      metadata,
    });
  }

  private persistMessages(
    accountId: string,
    folder: string,
    uidValidity: number,
    events: readonly CanonicalEvent[],
    lastUid: number,
    nowMs: number,
    cursorMode: 'insert' | 'update',
  ): number {
    const nowIso = new Date(nowMs).toISOString();
    return this.db.client.transaction((): number => {
      let emitted = 0;
      for (const event of events) {
        const inserted = this.db.db
          .insert(pushOutbox)
          .values({
            id: randomUUID(),
            eventId: event.eventId,
            idempotencyKey: event.idempotencyKey,
            sourceKey: event.sourceKey,
            payloadJson: JSON.stringify(event),
            status: 'pending',
            attemptCount: 0,
            nextAttemptAt: nowMs,
            lastError: null,
            lastStatusCode: null,
            createdAt: nowIso,
            updatedAt: nowIso,
            deliveredAt: null,
          })
          .onConflictDoNothing()
          .returning({ id: pushOutbox.id })
          .all();
        if (inserted.length > 0) emitted += 1;
      }

      if (cursorMode === 'insert') {
        this.db.db
          .insert(mailboxCursors)
          .values({
            id: randomUUID(),
            accountId,
            folder,
            uidValidity,
            lastUid,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .onConflictDoNothing()
          .run();
      } else {
        this.db.db
          .update(mailboxCursors)
          .set({ lastUid, updatedAt: nowIso })
          .where(and(eq(mailboxCursors.accountId, accountId), eq(mailboxCursors.folder, folder)))
          .run();
      }

      return emitted;
    })();
  }

  private writePollLog(
    accountId: string,
    folder: string,
    entry: {
      status: PollLogStatus;
      fetchedCount: number;
      emittedCount: number;
      durationMs: number;
      error: string | null;
      errorCode?: string | null;
      startedMs: number;
    },
  ): void {
    if (entry.status === 'success' && entry.fetchedCount === 0 && entry.emittedCount === 0) {
      return;
    }
    this.db.db
      .insert(pollLogs)
      .values({
        id: randomUUID(),
        accountId,
        folder,
        status: entry.status,
        fetchedCount: entry.fetchedCount,
        emittedCount: entry.emittedCount,
        durationMs: entry.durationMs,
        error: entry.error,
        errorCode: entry.errorCode ?? null,
        startedAt: new Date(entry.startedMs).toISOString(),
        finishedAt: new Date(this.now()).toISOString(),
      })
      .run();
    prunePollLogs(this.db, this.maxPollLogs);
    this.onPollLog?.(accountId);
  }
}
