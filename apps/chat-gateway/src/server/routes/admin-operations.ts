import { pushProviderTypeSchema } from '@mg/shared';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  deliveryJobs,
  formatChinaQuotaDate,
  gatewaySettingsPatchSchema,
  providerAccounts,
  quotaCounters,
  readGatewaySettings,
  updateGatewaySettings,
} from '../db';
import type { ChatGatewayRuntime } from '../runtime';

const batchRedriveSchema = z.object({
  ids: z.array(z.string().trim().min(1)).max(500).optional(),
  status: z.enum(['dead_letter', 'retrying']).optional(),
  providerAccountId: z.string().trim().min(1).optional(),
  channelAlias: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

const deliveryStatusFilterSchema = z.enum([
  'pending',
  'processing',
  'delivered',
  'retrying',
  'dead_letter',
]);

const quotaDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD');

function parseIntegerQuery(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function registerAdminOperationRoutes(app: Hono, runtime: ChatGatewayRuntime): void {
  // ---------------------------------------------------------------------------
  // Deliveries, Dead-Letter Queue (DLQ) & Manual Redrive
  // ---------------------------------------------------------------------------
  app.get('/api/deliveries', (c) => {
    const statusParam = c.req.query('status');
    const channelAliasParam = c.req.query('channelAlias');
    const providerAccountIdParam = c.req.query('providerAccountId');
    const providerTypeParam = c.req.query('providerType');
    const dispatchIdParam = c.req.query('dispatchId');
    const limit = parseIntegerQuery(c.req.query('limit'), 50, 1, 200);
    const offset = parseIntegerQuery(c.req.query('offset'), 0, 0, 100_000);

    const conditions = [];
    if (statusParam) {
      const parsedStatus = deliveryStatusFilterSchema.safeParse(statusParam);
      if (!parsedStatus.success) {
        return c.json({ ok: false, error: `Invalid delivery status "${statusParam}"` }, 400);
      }
      conditions.push(eq(deliveryJobs.status, parsedStatus.data));
    }
    if (channelAliasParam) {
      conditions.push(eq(deliveryJobs.channelAlias, channelAliasParam));
    }
    if (providerAccountIdParam) {
      conditions.push(eq(deliveryJobs.providerAccountId, providerAccountIdParam));
    }
    if (providerTypeParam) {
      const parsedType = pushProviderTypeSchema.safeParse(providerTypeParam);
      if (!parsedType.success || !runtime.providers.has(parsedType.data)) {
        return c.json({ ok: false, error: `Invalid providerType "${providerTypeParam}"` }, 400);
      }
      conditions.push(eq(deliveryJobs.providerType, parsedType.data));
    }
    if (dispatchIdParam) {
      conditions.push(eq(deliveryJobs.dispatchId, dispatchIdParam));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const items = whereClause
      ? runtime.db.db
          .select()
          .from(deliveryJobs)
          .where(whereClause)
          .orderBy(desc(deliveryJobs.createdAt), desc(deliveryJobs.id))
          .limit(limit)
          .offset(offset)
          .all()
      : runtime.db.db
          .select()
          .from(deliveryJobs)
          .orderBy(desc(deliveryJobs.createdAt), desc(deliveryJobs.id))
          .limit(limit)
          .offset(offset)
          .all();

    const totalRow = whereClause
      ? runtime.db.db
          .select({ count: sql<number>`count(*)` })
          .from(deliveryJobs)
          .where(whereClause)
          .get()
      : runtime.db.db
          .select({ count: sql<number>`count(*)` })
          .from(deliveryJobs)
          .get();

    const statusCounts = runtime.db.db
      .select({
        status: deliveryJobs.status,
        count: sql<number>`count(*)`,
      })
      .from(deliveryJobs)
      .groupBy(deliveryJobs.status)
      .all();

    const summary = {
      pending: 0,
      processing: 0,
      retrying: 0,
      delivered: 0,
      deadLetter: 0,
    };
    for (const row of statusCounts) {
      const count = Number(row.count);
      if (row.status === 'pending') summary.pending = count;
      else if (row.status === 'processing') summary.processing = count;
      else if (row.status === 'retrying') summary.retrying = count;
      else if (row.status === 'delivered') summary.delivered = count;
      else if (row.status === 'dead_letter') summary.deadLetter = count;
    }

    return c.json({
      ok: true,
      items,
      total: Number(totalRow?.count ?? 0),
      limit,
      offset,
      summary,
    });
  });

  app.get('/api/deliveries/:id', (c) => {
    const id = c.req.param('id');
    const row = runtime.db.db.select().from(deliveryJobs).where(eq(deliveryJobs.id, id)).get();
    if (!row) {
      return c.json({ ok: false, error: 'Delivery job not found' }, 404);
    }
    return c.json({ ok: true, delivery: row });
  });

  app.post('/api/deliveries/redrive', async (c) => {
    const rawText = await c.req.text();
    let parsedInput: z.infer<typeof batchRedriveSchema> = {};

    if (rawText.trim().length > 0) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
      }
      const parsed = batchRedriveSchema.safeParse(parsedJson);
      if (!parsed.success) {
        return c.json(
          {
            ok: false,
            error: 'Invalid batch redrive payload',
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          },
          400,
        );
      }
      parsedInput = parsed.data;
    }

    const result = runtime.worker.redriveBatch(parsedInput);
    return c.json({
      ok: true,
      redrivenCount: result.redrivenCount,
      ids: result.ids,
    });
  });

  app.post('/api/deliveries/:id/redrive', (c) => {
    const id = c.req.param('id');
    const outcome = runtime.worker.redriveJob(id);
    if (!outcome.ok) {
      if (outcome.reason === 'not_found') {
        return c.json({ ok: false, error: 'Delivery job not found' }, 404);
      }
      return c.json(
        {
          ok: false,
          error: `Delivery job in status "${outcome.currentStatus ?? 'unknown'}" cannot be redriven`,
        },
        409,
      );
    }
    return c.json({ ok: true, delivery: outcome.job });
  });

  // ---------------------------------------------------------------------------
  // Daily Quotas (QQ Bot 1000/day per-account, per-target visibility)
  // ---------------------------------------------------------------------------
  app.get('/api/quotas', (c) => {
    const rawDate = c.req.query('date');
    const providerAccountId = c.req.query('providerAccountId');

    let quotaDate = formatChinaQuotaDate(runtime.now());
    if (rawDate !== undefined && rawDate.trim().length > 0) {
      const parsedDate = quotaDateSchema.safeParse(rawDate.trim());
      if (!parsedDate.success) {
        return c.json({ ok: false, error: 'Invalid date format (expected YYYY-MM-DD)' }, 400);
      }
      quotaDate = parsedDate.data;
    }

    const conditions = [eq(quotaCounters.quotaDate, quotaDate)];
    if (providerAccountId) {
      conditions.push(eq(quotaCounters.providerAccountId, providerAccountId));
    }

    const rows = runtime.db.db
      .select({
        id: quotaCounters.id,
        providerAccountId: quotaCounters.providerAccountId,
        providerAccountName: providerAccounts.name,
        providerType: quotaCounters.providerType,
        targetType: quotaCounters.targetType,
        targetId: quotaCounters.targetId,
        quotaDate: quotaCounters.quotaDate,
        sentCount: quotaCounters.sentCount,
        dailyLimit: quotaCounters.dailyLimit,
        warningThreshold: quotaCounters.warningThreshold,
        warningTriggered: quotaCounters.warningTriggered,
        updatedAt: quotaCounters.updatedAt,
      })
      .from(quotaCounters)
      .innerJoin(providerAccounts, eq(quotaCounters.providerAccountId, providerAccounts.id))
      .where(and(...conditions))
      .orderBy(desc(quotaCounters.sentCount), asc(quotaCounters.providerAccountId))
      .all();

    return c.json({
      ok: true,
      date: quotaDate,
      quotas: rows,
    });
  });

  // ---------------------------------------------------------------------------
  // System Settings
  // ---------------------------------------------------------------------------
  app.get('/api/settings', (c) => {
    const settings = readGatewaySettings(runtime.db);
    return c.json({
      ok: true,
      settings,
      runtime: {
        mode: runtime.secrets.mode,
        internalApiTokenConfigured: runtime.secrets.internalApiToken.length > 0,
      },
    });
  });

  app.patch('/api/settings', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = gatewaySettingsPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid settings payload',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
        400,
      );
    }

    try {
      const updated = updateGatewaySettings(runtime.db, parsed.data, runtime.now());
      return c.json({ ok: true, settings: updated });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return c.json(
          {
            ok: false,
            error: 'Invalid settings constraints',
            issues: err.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          },
          400,
        );
      }
      throw err;
    }
  });
}
