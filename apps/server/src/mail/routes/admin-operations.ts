import { canonicalEventSchema, parseJsonBody, parseQuery } from '@mg/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { MAIL_CONSOLE_DEFAULTS } from '@mg/shared/defaults';
import {
  extractImapMessageRef,
  extractMailSyncTrace,
  type ImapMessageRef,
  type MailSyncTrace,
  type OutboxAttachmentSummary,
  type OutboxDetailEvent,
  type PollLogEntry,
  type PollLogMessageSummary,
  type PollTrigger,
  POLL_TRIGGERS,
} from '@mg/shared/contracts';
import { MAIL_CONSOLE_QUERY_LIMITS, MAIL_OUTBOX_LIMITS } from '../defaults';
import { pollLogs, pushOutbox, type PushOutboxRow } from '../db';
import { AccountNotFoundError, MailReplayError } from '../imap/poller';
import { ImapConnectionError } from '../imap/types';
import {
  isPurgeable,
  isRetryable,
  parseHubRoutes,
  pendingPhase,
  retryModeFor,
} from '../outbox/status';
import { OUTBOX_STATUSES } from '../outbox/worker';
import { getStoredGlobalMailProxyUrl, redactProxyCredentials } from '../proxy';
import type { MailCollectorRuntime } from '../runtime';

const listQuerySchema = z.object({
  accountId: z.string().trim().min(1).optional(),
  status: z.string().trim().min(1).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAIL_CONSOLE_DEFAULTS.pollLogLimitMax)
    .default(MAIL_CONSOLE_DEFAULTS.pollLogLimit),
  offset: z.coerce.number().int().min(0).max(MAIL_CONSOLE_QUERY_LIMITS.maxOffset).default(0),
});

const batchFilterSchema = z
  .object({
    ids: z
      .array(z.string().trim().min(1))
      .min(1)
      .max(MAIL_OUTBOX_LIMITS.idFilterMaxCount)
      .optional(),
    status: z.enum(OUTBOX_STATUSES).optional(),
  })
  .refine((filter) => filter.ids !== undefined || filter.status !== undefined, {
    error: 'Select outbox entries or a status',
  });

const imapReplaySchema = z.object({
  accountId: z.string().trim().min(1),
  folder: z.string().trim().min(1),
  uid: z.number().int().positive(),
  uidValidity: z.number().int().nonnegative().optional(),
  sourceEventId: z.string().trim().min(1).optional(),
});

interface OutboxSummary {
  title?: string;
  senderAddress?: string;
  occurredAt?: string;
  imapRef?: ImapMessageRef;
  mailSync?: MailSyncTrace;
}

function nullableMetaString(metadata: Record<string, unknown>, key: string): string | null {
  const value = metadata[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function nullableMetaInt(metadata: Record<string, unknown>, key: string): number | null {
  const value = metadata[key];
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function parseOutboxAttachments(metadata: Record<string, unknown>): OutboxAttachmentSummary[] {
  const raw = metadata.attachments;
  if (!Array.isArray(raw)) return [];
  const items: OutboxAttachmentSummary[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const candidate = entry as Record<string, unknown>;
    const filename = typeof candidate.filename === 'string' ? candidate.filename : '';
    const contentType =
      typeof candidate.contentType === 'string'
        ? candidate.contentType
        : 'application/octet-stream';
    const size =
      typeof candidate.size === 'number' && Number.isFinite(candidate.size) ? candidate.size : null;
    if (!filename && !contentType) continue;
    items.push({ filename: filename || 'attachment', contentType, size });
  }
  return items;
}

function parseOutboxDetailEvent(raw: string): OutboxDetailEvent | null {
  try {
    const parsed = canonicalEventSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const event = parsed.data;
    const meta = event.metadata;
    const attachments = parseOutboxAttachments(meta);
    const mailSync = extractMailSyncTrace(meta);
    return {
      eventId: event.eventId,
      idempotencyKey: event.idempotencyKey,
      sourceKey: event.sourceKey,
      occurredAt: event.occurredAt,
      receivedAt: event.receivedAt,
      title: event.title,
      content: event.content,
      sender: {
        ...(event.sender.name ? { name: event.sender.name } : {}),
        ...(event.sender.address ? { address: event.sender.address } : {}),
      },
      recipientName: nullableMetaString(meta, 'recipientName'),
      recipientAddress: nullableMetaString(meta, 'recipientAddress'),
      accountId: nullableMetaString(meta, 'accountId'),
      accountName: nullableMetaString(meta, 'accountName'),
      accountAddress: nullableMetaString(meta, 'accountAddress'),
      folder: nullableMetaString(meta, 'folder'),
      uid: nullableMetaInt(meta, 'uid'),
      uidValidity: nullableMetaInt(meta, 'uidValidity'),
      attachmentCount: nullableMetaInt(meta, 'attachmentCount') ?? attachments.length,
      attachments,
      truncated: meta.truncated === true,
      originalLength: nullableMetaInt(meta, 'originalLength'),
      parseError: nullableMetaString(meta, 'parseError'),
      ...(mailSync ? { mailSync } : {}),
    };
  } catch {
    return null;
  }
}

function summarizeOutboxPayload(raw: string): OutboxSummary {
  try {
    const parsed = canonicalEventSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return {};
    const imapRef = extractImapMessageRef(parsed.data.metadata);
    const mailSync = extractMailSyncTrace(parsed.data.metadata);
    return {
      title: parsed.data.title,
      ...(parsed.data.sender.address ? { senderAddress: parsed.data.sender.address } : {}),
      occurredAt: parsed.data.occurredAt,
      ...(imapRef ? { imapRef } : {}),
      ...(mailSync ? { mailSync } : {}),
    };
  } catch {
    return {};
  }
}

function serializeOutboxRow(row: PushOutboxRow, attemptLimit: number) {
  const summary = summarizeOutboxPayload(row.payloadJson);
  return {
    id: row.id,
    eventId: row.eventId,
    idempotencyKey: row.idempotencyKey,
    sourceKey: row.sourceKey,
    status: row.status,
    attemptCount: row.attemptCount,
    /** Automatic attempts allowed before the row parks as `failed`; drives the N/M display. */
    maxAttemptCount: attemptLimit,
    nextAttemptAt: row.nextAttemptAt,
    lastError: row.lastError,
    lastStatusCode: row.lastStatusCode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deliveredAt: row.deliveredAt,
    /** Dispatch generation sent to the Hub; bumped by a replay. */
    dispatchAttempt: row.dispatchAttempt,
    /** Terminal Hub outcome, or `processing`/`legacy`; `null` while no acknowledgement arrived. */
    hubStatus: row.hubStatus,
    hubStatusReason: row.hubStatusReason,
    hubRoutes: parseHubRoutes(row.hubRoutesJson),
    hubUpdatedAt: row.hubUpdatedAt,
    hubAttempt: row.hubAttempt,
    pollLogId: row.pollLogId ?? null,
    /**
     * Server-decided eligibility so the UI never re-derives retry/purge rules.
     * `retryable` covers both a queued row pulled forward and a settled row replayed.
     */
    retryable: isRetryable(row),
    retryMode: retryModeFor(row),
    /** For a queued row: never sent yet vs waiting out a backoff. `null` for other statuses. */
    pendingPhase: pendingPhase(row),
    purgeable: isPurgeable(row),
    ...summary,
  };
}

function parsePollLogMessages(raw: string | null): PollLogMessageSummary[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const items: PollLogMessageSummary[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      if (typeof item.uid !== 'number' || typeof item.eventId !== 'string') continue;
      items.push({
        uid: item.uid,
        eventId: item.eventId,
        outboxId: typeof item.outboxId === 'string' ? item.outboxId : null,
        subject: typeof item.subject === 'string' ? item.subject : '',
        senderName: typeof item.senderName === 'string' ? item.senderName : null,
        senderAddress: typeof item.senderAddress === 'string' ? item.senderAddress : null,
        occurredAt: typeof item.occurredAt === 'string' ? item.occurredAt : null,
        size: typeof item.size === 'number' ? item.size : null,
        fetchMode:
          item.fetchMode === 'full' ||
          item.fetchMode === 'selective' ||
          item.fetchMode === 'oversized' ||
          item.fetchMode === 'empty'
            ? item.fetchMode
            : 'full',
        parseMs: typeof item.parseMs === 'number' ? item.parseMs : 0,
        emitted: item.emitted === true,
        ...(typeof item.parseError === 'string' ? { parseError: item.parseError } : {}),
      });
    }
    return items;
  } catch {
    return [];
  }
}

function serializePollLogRow(
  row: typeof pollLogs.$inferSelect,
  includeMessages = false,
): PollLogEntry {
  const trigger =
    typeof row.trigger === 'string' && (POLL_TRIGGERS as readonly string[]).includes(row.trigger)
      ? (row.trigger as PollTrigger)
      : null;
  return {
    id: row.id,
    accountId: row.accountId,
    folder: row.folder,
    status: row.status as PollLogEntry['status'],
    fetchedCount: row.fetchedCount,
    emittedCount: row.emittedCount,
    durationMs: row.durationMs,
    trigger,
    connectionReused: row.connectionReused ?? null,
    connectMs: row.connectMs ?? null,
    openFolderMs: row.openFolderMs ?? null,
    fetchMs: row.fetchMs ?? null,
    parseMs: row.parseMs ?? null,
    persistMs: row.persistMs ?? null,
    ...(includeMessages ? { messages: parsePollLogMessages(row.messagesJson) } : {}),
    error: row.error,
    errorCode: row.errorCode,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}

export function readOutboxEntries(runtime: MailCollectorRuntime, ids: string[]) {
  if (!ids.length) return [];
  return runtime.db.db
    .select()
    .from(pushOutbox)
    .where(inArray(pushOutbox.id, sql`(SELECT value FROM json_each(${JSON.stringify(ids)}))`))
    .all()
    .map((row) => serializeOutboxRow(row, runtime.outbox.maxAttemptCount));
}

export function registerAdminOperationRoutes(app: Hono, runtime: MailCollectorRuntime): void {
  // Read-only proxy view for mailbox editors; global proxy writes go through Hub settings.
  app.get('/settings', (c) => {
    const raw = getStoredGlobalMailProxyUrl(runtime.db, runtime.secrets.encryptKey);
    return c.json({
      ok: true,
      settings: { proxyUrl: raw ? redactProxyCredentials(raw) : null },
    });
  });

  app.get('/poll-logs', (c) => {
    const parsed = parseQuery(c, listQuerySchema, 'Invalid poll log query');
    if (!parsed.ok) return parsed.response;
    const conditions = [];
    if (parsed.data.accountId) conditions.push(eq(pollLogs.accountId, parsed.data.accountId));
    if (parsed.data.status) conditions.push(eq(pollLogs.status, parsed.data.status));
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const rows = runtime.db.db
      .select()
      .from(pollLogs)
      .where(whereClause)
      .orderBy(desc(pollLogs.startedAt), desc(pollLogs.id))
      .limit(parsed.data.limit)
      .offset(parsed.data.offset)
      .all();
    const totalRow = runtime.db.db
      .select({ count: sql<number>`count(*)` })
      .from(pollLogs)
      .where(whereClause)
      .get();
    return c.json({
      ok: true,
      logs: rows.map((row) => serializePollLogRow(row, false)),
      total: Number(totalRow?.count ?? 0),
      limit: parsed.data.limit,
      offset: parsed.data.offset,
    });
  });

  app.get('/poll-logs/:id', (c: Context) => {
    const id = (c.req.param('id') ?? '').trim();
    if (!id) return c.json({ ok: false, error: 'Missing poll log id' }, 400);
    const row = runtime.db.db.select().from(pollLogs).where(eq(pollLogs.id, id)).get();
    if (!row) return c.json({ ok: false, error: 'Poll log not found' }, 404);
    const messages = parsePollLogMessages(row.messagesJson);
    return c.json({
      ok: true,
      log: serializePollLogRow(row, true),
      messages,
    });
  });

  app.get('/outbox/:id', (c: Context) => {
    const id = (c.req.param('id') ?? '').trim();
    if (!id) return c.json({ ok: false, error: 'Missing outbox id' }, 400);
    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    if (!row) return c.json({ ok: false, error: 'Outbox entry not found' }, 404);
    return c.json({
      ok: true,
      detail: {
        entry: serializeOutboxRow(row, runtime.outbox.maxAttemptCount),
        event: parseOutboxDetailEvent(row.payloadJson),
      },
    });
  });

  app.post('/outbox/retry', async (c) => {
    const parsed = await parseJsonBody(c, batchFilterSchema, 'Invalid retry payload');
    if (!parsed.ok) return parsed.response;
    const result = runtime.outbox.retryBatch({
      ...(parsed.data.ids ? { ids: parsed.data.ids } : {}),
      ...(parsed.data.status ? { status: parsed.data.status } : {}),
    });
    return c.json({ ok: true, ...result });
  });

  app.post('/outbox/:id/retry', (c: Context) => {
    const outcome = runtime.outbox.retryJob(c.req.param('id') ?? '');
    if (!outcome.ok) {
      return c.json(
        {
          ok: false,
          error: `Cannot retry outbox entry (${outcome.reason})`,
          ...(outcome.currentStatus ? { currentStatus: outcome.currentStatus } : {}),
        },
        outcome.reason === 'not_found' ? 404 : 409,
      );
    }
    return c.json({
      ok: true,
      mode: outcome.mode,
      entry: serializeOutboxRow(outcome.job, runtime.outbox.maxAttemptCount),
    });
  });

  app.post('/outbox/purge', async (c) => {
    const parsed = await parseJsonBody(c, batchFilterSchema, 'Invalid purge payload');
    if (!parsed.ok) return parsed.response;
    const result = runtime.outbox.purge({
      ...(parsed.data.ids ? { ids: parsed.data.ids } : {}),
      ...(parsed.data.status ? { status: parsed.data.status } : {}),
    });
    return c.json({ ok: true, ...result });
  });

  app.post('/replay', async (c) => {
    const parsed = await parseJsonBody(c, imapReplaySchema, 'Invalid IMAP replay payload');
    if (!parsed.ok) return parsed.response;
    try {
      const result = await runtime.poller.replayMessage(parsed.data);
      runtime.outbox.notifyEnqueued([result.job.id]);
      return c.json({
        ok: true,
        eventId: result.event.eventId,
        entry: serializeOutboxRow(result.job, runtime.outbox.maxAttemptCount),
      });
    } catch (err) {
      if (err instanceof AccountNotFoundError) {
        return c.json({ ok: false, error: err.message, code: 'account_not_found' }, 404);
      }
      if (err instanceof MailReplayError) {
        return c.json(
          { ok: false, error: err.message, code: err.code },
          err.code === 'message_not_found' ? 404 : 409,
        );
      }
      if (err instanceof ImapConnectionError) {
        return c.json({ ok: false, error: err.message, code: err.code }, 502);
      }
      throw err;
    }
  });
}
