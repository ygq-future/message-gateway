import { canonicalEventSchema, formatZodIssues, readJsonBody } from '@mg/shared';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { MAIL_CONSOLE_DEFAULTS } from '@mg/shared/defaults';
import { MAIL_CONSOLE_QUERY_LIMITS, MAIL_OUTBOX_LIMITS } from '../defaults';
import { mailAccounts, pollLogs, pushOutbox, type PushOutboxRow } from '../db';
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

const outboxQuerySchema = z.object({
  status: z.enum(OUTBOX_STATUSES).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAIL_CONSOLE_DEFAULTS.outboxLimitMax)
    .default(MAIL_CONSOLE_DEFAULTS.outboxLimit),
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

interface OutboxSummary {
  title?: string;
  senderAddress?: string;
  occurredAt?: string;
}

function summarizeOutboxPayload(raw: string): OutboxSummary {
  try {
    const parsed = canonicalEventSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return {};
    return {
      title: parsed.data.title,
      ...(parsed.data.sender.address ? { senderAddress: parsed.data.sender.address } : {}),
      occurredAt: parsed.data.occurredAt,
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
  app.get('/api/settings', (c) => {
    const raw = getStoredGlobalMailProxyUrl(runtime.db, runtime.secrets.encryptKey);
    return c.json({
      ok: true,
      settings: { proxyUrl: raw ? redactProxyCredentials(raw) : null },
    });
  });
  app.get('/api/overview', (c) => {
    const nowMs = runtime.now();
    const sinceIso = new Date(nowMs - MAIL_CONSOLE_DEFAULTS.overviewWindowMs).toISOString();
    const accountRows = runtime.db.db
      .select({ enabled: mailAccounts.enabled })
      .from(mailAccounts)
      .all();
    const statusRows = runtime.db.db
      .select({ status: pushOutbox.status, count: sql<number>`count(*)` })
      .from(pushOutbox)
      .groupBy(pushOutbox.status)
      .all();
    const outbox: Record<string, number> = {
      pending: 0,
      processing: 0,
      delivered: 0,
      failed: 0,
    };
    let outboxTotal = 0;
    for (const row of statusRows) {
      const count = Number(row.count);
      outbox[row.status] = count;
      outboxTotal += count;
    }
    const collected = runtime.db.db
      .select({ count: sql<number>`count(*)` })
      .from(pushOutbox)
      .where(gte(pushOutbox.createdAt, sinceIso))
      .get();
    const lastLog = runtime.db.db
      .select()
      .from(pollLogs)
      .orderBy(desc(pollLogs.startedAt))
      .limit(1)
      .get();

    return c.json({
      ok: true,
      overview: {
        accounts: {
          total: accountRows.length,
          enabled: accountRows.filter((row) => row.enabled).length,
        },
        outbox: { ...outbox, total: outboxTotal },
        collected24h: Number(collected?.count ?? 0),
        lastPoll: lastLog
          ? {
              accountId: lastLog.accountId,
              folder: lastLog.folder,
              status: lastLog.status,
              startedAt: lastLog.startedAt,
              finishedAt: lastLog.finishedAt,
              fetchedCount: lastLog.fetchedCount,
              emittedCount: lastLog.emittedCount,
              error: lastLog.error,
              errorCode: lastLog.errorCode,
            }
          : null,
      },
    });
  });

  app.get('/api/poll-logs', (c) => {
    const parsed = listQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid poll log query', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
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
      logs: rows,
      total: Number(totalRow?.count ?? 0),
      limit: parsed.data.limit,
      offset: parsed.data.offset,
    });
  });

  app.get('/api/outbox', (c) => {
    const parsed = outboxQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid outbox query', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    const whereClause = parsed.data.status ? eq(pushOutbox.status, parsed.data.status) : undefined;
    const rows = runtime.db.db
      .select()
      .from(pushOutbox)
      .where(whereClause)
      .orderBy(desc(pushOutbox.createdAt), desc(pushOutbox.id))
      .limit(parsed.data.limit)
      .offset(parsed.data.offset)
      .all();
    const totalRow = runtime.db.db
      .select({ count: sql<number>`count(*)` })
      .from(pushOutbox)
      .where(whereClause)
      .get();
    return c.json({
      ok: true,
      entries: rows.map((row) => serializeOutboxRow(row, runtime.outbox.maxAttemptCount)),
      total: Number(totalRow?.count ?? 0),
      limit: parsed.data.limit,
      offset: parsed.data.offset,
    });
  });

  app.post('/api/outbox/retry', async (c) => {
    const raw = await readJsonBody(c);
    const parsed = batchFilterSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid retry payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    const result = runtime.outbox.retryBatch({
      ...(parsed.data.ids ? { ids: parsed.data.ids } : {}),
      ...(parsed.data.status ? { status: parsed.data.status } : {}),
    });
    return c.json({ ok: true, ...result });
  });

  app.post('/api/outbox/:id/retry', (c: Context) => {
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

  app.post('/api/outbox/purge', async (c) => {
    const raw = await readJsonBody(c);
    const parsed = batchFilterSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid purge payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    const result = runtime.outbox.purge({
      ...(parsed.data.ids ? { ids: parsed.data.ids } : {}),
      ...(parsed.data.status ? { status: parsed.data.status } : {}),
    });
    return c.json({ ok: true, ...result });
  });
}
