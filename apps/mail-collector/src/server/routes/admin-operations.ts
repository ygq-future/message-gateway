import { canonicalEventSchema } from '@mg/shared';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { mailAccounts, pollLogs, pushOutbox, type PushOutboxRow } from '../db';
import { OUTBOX_STATUSES } from '../outbox/worker';
import type { MailCollectorRuntime } from '../runtime';
import { formatIssues, readJsonBody } from './http';

const listQuerySchema = z.object({
  accountId: z.string().trim().min(1).optional(),
  status: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const outboxQuerySchema = z.object({
  status: z.enum(OUTBOX_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const redriveSchema = z.object({
  ids: z.array(z.string().trim().min(1)).max(500).optional(),
  status: z.enum(OUTBOX_STATUSES).optional(),
});

const purgeSchema = z.object({
  ids: z.array(z.string().trim().min(1)).max(500).optional(),
  status: z.enum(OUTBOX_STATUSES).optional(),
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

function serializeOutboxRow(row: PushOutboxRow) {
  const summary = summarizeOutboxPayload(row.payloadJson);
  return {
    id: row.id,
    eventId: row.eventId,
    idempotencyKey: row.idempotencyKey,
    sourceKey: row.sourceKey,
    status: row.status,
    attemptCount: row.attemptCount,
    nextAttemptAt: row.nextAttemptAt,
    lastError: row.lastError,
    lastStatusCode: row.lastStatusCode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deliveredAt: row.deliveredAt,
    ...summary,
  };
}

export function registerAdminOperationRoutes(app: Hono, runtime: MailCollectorRuntime): void {
  app.get('/api/overview', (c) => {
    const nowMs = runtime.now();
    const sinceIso = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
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
        { ok: false, error: 'Invalid poll log query', issues: formatIssues(parsed.error) },
        400,
      );
    }
    const conditions = [];
    if (parsed.data.accountId) conditions.push(eq(pollLogs.accountId, parsed.data.accountId));
    if (parsed.data.status) conditions.push(eq(pollLogs.status, parsed.data.status));
    const rows = runtime.db.db
      .select()
      .from(pollLogs)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(pollLogs.startedAt))
      .limit(parsed.data.limit)
      .all();
    return c.json({ ok: true, logs: rows });
  });

  app.get('/api/outbox', (c) => {
    const parsed = outboxQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid outbox query', issues: formatIssues(parsed.error) },
        400,
      );
    }
    const rows = runtime.db.db
      .select()
      .from(pushOutbox)
      .where(parsed.data.status ? eq(pushOutbox.status, parsed.data.status) : undefined)
      .orderBy(desc(pushOutbox.createdAt))
      .limit(parsed.data.limit)
      .all();
    return c.json({ ok: true, entries: rows.map(serializeOutboxRow) });
  });

  app.post('/api/outbox/redrive', async (c) => {
    const raw = await readJsonBody(c);
    const parsed = redriveSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid redrive payload', issues: formatIssues(parsed.error) },
        400,
      );
    }
    const result = runtime.outbox.redriveBatch({
      ...(parsed.data.ids ? { ids: parsed.data.ids } : {}),
      ...(parsed.data.status ? { status: parsed.data.status } : {}),
    });
    return c.json({ ok: true, ...result });
  });

  app.post('/api/outbox/:id/retry', (c) => {
    const outcome = runtime.outbox.redriveJob(c.req.param('id'));
    if (!outcome.ok) {
      return c.json(
        { ok: false, error: `Cannot redrive outbox entry (${outcome.reason})` },
        outcome.reason === 'not_found' ? 404 : 409,
      );
    }
    return c.json({ ok: true, entry: serializeOutboxRow(outcome.job) });
  });

  app.post('/api/outbox/purge', async (c) => {
    const raw = await readJsonBody(c);
    const parsed = purgeSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid purge payload', issues: formatIssues(parsed.error) },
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
