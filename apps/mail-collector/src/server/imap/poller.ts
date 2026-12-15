import { createHash, randomUUID } from 'node:crypto';
import {
  canonicalEventSchema,
  createSilentLogger,
  type CanonicalEvent,
  type MailBodyHashes,
  type ServiceLogger,
} from '@mg/shared';
import { and, eq } from 'drizzle-orm';
import { MAIL_DIAGNOSTICS_LIMITS, MAIL_POLLER_DEFAULTS } from '../../defaults';
import { type FIRST_SYNC_POLICY_VALUES, parseFoldersJson } from '../accounts';
import {
  mailAccounts,
  mailboxCursors,
  pollLogs,
  pushOutbox,
  type MailAccountRow,
  type MailCollectorDbHandle,
} from '../db';
import { computeMailBodyHashes } from './body-hashes';
import { parseMailSource } from './parser';
import { readAccountSecret } from './probe';
import { getStoredGlobalMailProxyUrl, resolveMailProxyUrl } from '../proxy';
import {
  ImapConnectionError,
  type MailConnection,
  type MailConnectionFactory,
  type RawMailMessage,
} from './types';

export type FirstSyncPolicy = (typeof FIRST_SYNC_POLICY_VALUES)[number];

export const POLL_LOG_STATUSES = ['success', 'baseline', 'uidvalidity_reset', 'error'] as const;
export type PollLogStatus = (typeof POLL_LOG_STATUSES)[number];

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

export interface TruncatedBody {
  content: string;
  truncated: boolean;
  originalLength: number;
}

export function truncateMailBody(text: string, maxChars: number): TruncatedBody {
  const normalized = text.trim();
  if (normalized.length <= maxChars) {
    return { content: normalized, truncated: false, originalLength: normalized.length };
  }
  return {
    content: normalized.slice(0, maxChars),
    truncated: true,
    originalLength: normalized.length,
  };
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

  constructor(options: MailPollerOptions) {
    this.db = options.db;
    this.encryptKey = options.encryptKey;
    this.imapFactory = options.imapFactory;
    this.now = options.now ?? (() => Date.now());
    this.logger = options.logger ?? createSilentLogger('mail-collector');
  }

  async pollAccount(
    accountId: string,
    options?: { folders?: readonly string[] },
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

    const selectedFolders = options?.folders?.length
      ? [...new Set(options.folders)]
      : parseFoldersJson(account.foldersJson);
    const password = readAccountSecret(
      account.secretEnc,
      account.id,
      this.encryptKey,
      account.providerPreset,
    );
    const startedAtMs = this.now();

    let connection: MailConnection;
    try {
      const proxyUrl = resolveMailProxyUrl(
        account.proxyMode,
        account.proxyUrl,
        getStoredGlobalMailProxyUrl(this.db),
      );
      connection = await this.imapFactory.connect({
        host: account.imapHost,
        port: account.imapPort,
        secure: account.imapSecure,
        username: account.username,
        password: password,
        proxyUrl,
      });
    } catch (err) {
      this.recordAccountFailure(account, err);
      throw err;
    }

    const results: FolderPollResult[] = [];
    try {
      for (const folder of selectedFolders) {
        results.push(await this.pollFolder(connection, account, folder));
      }
    } finally {
      await connection.close();
    }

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
  ): Promise<FolderPollResult> {
    const startedMs = this.now();
    try {
      const state = await connection.openFolder(folder);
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
  ): Promise<FolderPollResult> {
    const baselineUid = Math.max(0, uidNext - 1);
    let messages: RawMailMessage[] = [];
    if (account.firstSyncPolicy === 'latest_n' && baselineUid > 0) {
      const fromUid = Math.max(1, uidNext - account.latestN);
      messages = await connection.fetchRange(folder, fromUid, baselineUid);
    }
    const nowMs = this.now();
    const events = await this.buildEvents({ account, folder, uidValidity, nowMs }, messages);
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
    const events: CanonicalEvent[] = [];
    for (const message of messages) {
      events.push(await this.buildEvent(context, message));
    }
    return events;
  }

  private async buildEvent(
    context: IngestContext,
    message: RawMailMessage,
  ): Promise<CanonicalEvent> {
    let subject = '';
    let text = '';
    let fromName: string | null = null;
    let fromAddress: string | null = null;
    let parsedDate: Date | null = null;
    let messageId: string | null = null;
    let attachmentCount = 0;
    let parseError: string | null = null;
    let bodyHashes: MailBodyHashes | null = null;

    try {
      const parsed = await parseMailSource(message.source);
      subject = parsed.subject;
      text = parsed.text;
      fromName = parsed.fromName;
      fromAddress = parsed.fromAddress;
      parsedDate = parsed.date;
      messageId = parsed.messageId;
      attachmentCount = parsed.attachmentCount;
      bodyHashes = computeMailBodyHashes(parsed.text);
    } catch (err) {
      parseError = errorMessage(err);
      this.logger.warn('poller', 'Mail body parse failed; enqueueing metadata-only event', {
        accountId: context.account.id,
        folder: context.folder,
        uid: message.uid,
        error: err,
      });
    }

    const body = truncateMailBody(text, context.account.bodyMaxChars);
    const sender: { name?: string; address?: string } = {};
    if (fromName) sender.name = fromName;
    if (fromAddress) sender.address = fromAddress;

    const metadata: Record<string, unknown> = {
      accountId: context.account.id,
      accountName: context.account.name,
      folder: context.folder,
      uid: message.uid,
      uidValidity: context.uidValidity,
      messageId,
      attachmentCount,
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
  }
}

export interface MailPollSchedulerOptions {
  db: MailCollectorDbHandle;
  poller: MailPoller;
  now?: () => number;
  tickIntervalMs?: number;
  logger?: ServiceLogger;
}

/**
 * Periodically polls enabled accounts whose per-account interval has elapsed. Polls are
 * sequential and never overlap, so a slow mailbox cannot stack duplicate runs.
 */
export class MailPollScheduler {
  private readonly db: MailCollectorDbHandle;
  private readonly poller: MailPoller;
  private readonly now: () => number;
  private readonly tickIntervalMs: number;
  private readonly logger: ServiceLogger;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;

  constructor(options: MailPollSchedulerOptions) {
    this.db = options.db;
    this.poller = options.poller;
    this.now = options.now ?? (() => Date.now());
    this.tickIntervalMs = options.tickIntervalMs ?? MAIL_POLLER_DEFAULTS.tickIntervalMs;
    this.logger = options.logger ?? createSilentLogger('mail-collector');
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickIntervalMs);
    void this.tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.running) {
      await this.running;
    }
  }

  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) return this.running;
    this.running = this.runDueAccounts()
      .catch((err: unknown) => {
        this.logger.error('scheduler', 'Poll scheduler tick failed', { error: err });
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async runDueAccounts(): Promise<void> {
    const nowMs = this.now();
    const accounts = this.db.db
      .select()
      .from(mailAccounts)
      .where(eq(mailAccounts.enabled, true))
      .all();

    for (const account of accounts) {
      if (this.stopped) return;
      if (!this.isDue(account.lastPolledAt, account.pollIntervalSeconds, nowMs)) continue;
      try {
        await this.poller.pollAccount(account.id);
      } catch (err) {
        if (err instanceof AccountNotFoundError || err instanceof AccountDisabledError) continue;
        this.logger.error('scheduler', 'Scheduled mailbox poll failed', {
          accountId: account.id,
          error: err,
        });
      }
    }
  }

  private isDue(lastPolledAt: string | null, intervalSeconds: number, nowMs: number): boolean {
    if (!lastPolledAt) return true;
    const lastMs = Date.parse(lastPolledAt);
    if (Number.isNaN(lastMs)) return true;
    return lastMs + intervalSeconds * 1000 <= nowMs;
  }
}
