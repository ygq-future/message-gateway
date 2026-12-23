import { canonicalEventSchema, formatZodIssues, readJsonBody } from '@mg/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { MAIL_CONSOLE_DEFAULTS } from '@mg/shared/defaults';
import { MAIL_CONSOLE_QUERY_LIMITS, MAIL_OUTBOX_LIMITS } from '../defaults';
import { pollLogs, pushOutbox, type PushOutboxRow } from '../db';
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
  app.get('/settings', (c) => {
    const raw = getStoredGlobalMailProxyUrl(runtime.db, runtime.secrets.encryptKey);
    return c.json({
      ok: true,
      settings: { proxyUrl: raw ? redactProxyCredentials(raw) : null },
    });
  });

  app.get('/poll-logs', (c) => {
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

  app.post('/outbox/retry', async (c) => {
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
