import { constantTimeEqual, pushProviderTypeSchema } from '@mg/shared';
import { PAGINATION_DEFAULTS, QUOTA_DEFAULTS, TOKEN_DEFAULTS } from '../../defaults';
import { and, asc, desc, eq, gte, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  channelAliases,
  channelBindings,
  deliveryJobs,
  formatChinaQuotaDate,
  gatewaySettingsPatchSchema,
  providerAccounts,
  quotaCounters,
  readGatewaySettings,
  updateGatewaySettings,
} from '../db';
import { translatePersistedDeliveryError } from '../diagnostics';
import type { ChatGatewayRuntime } from '../runtime';
const batchRedriveSchema = z.object({
  ids: z.array(z.string().trim().min(1)).max(PAGINATION_DEFAULTS.redriveMaxIds).optional(),
  status: z.enum(['dead_letter', 'retrying']).optional(),
  providerAccountId: z.string().trim().min(1).optional(),
  channelAlias: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(PAGINATION_DEFAULTS.redriveMaxLimit).optional(),
});

const deliveryStatusFilterSchema = z.enum([
  'pending',
  'processing',
  'delivered',
  'retrying',
  'dead_letter',
]);

const quotaDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD');

const verifyInternalTokenSchema = z.object({
  token: z.string().min(1, 'token is required'),
});

function maskSecretToken(token: string): string {
  if (token.length <= 8) {
    return '••••••••';
  }
  const edge = TOKEN_DEFAULTS.previewEdgeChars;
  return `${token.slice(0, edge)}${TOKEN_DEFAULTS.mask}${token.slice(-edge)}`;
}

function startOfQuotaDayIso(quotaDate: string): string {
  const offsetMinutes = QUOTA_DEFAULTS.resetOffsetMinutes;
  const sign = offsetMinutes < 0 ? '-' : '+';
  const absMinutes = Math.abs(offsetMinutes);
  const hours = String(Math.floor(absMinutes / 60)).padStart(2, '0');
  const minutes = String(absMinutes % 60).padStart(2, '0');
  return new Date(`${quotaDate}T00:00:00.000${sign}${hours}:${minutes}`).toISOString();
}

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
  // Overview Summary (provider health, today's counts, QQ daily quota progress)
  // ---------------------------------------------------------------------------
  app.get('/api/overview', (c) => {
    const nowMs = runtime.now();
    const quotaDate = formatChinaQuotaDate(nowMs);
    const todayStartIso = startOfQuotaDayIso(quotaDate);
    const settings = readGatewaySettings(runtime.db);

    const accountRows = runtime.db.db
      .select()
      .from(providerAccounts)
      .orderBy(asc(providerAccounts.createdAt), asc(providerAccounts.id))
      .all();

    const bindingCounts = runtime.db.db
      .select({
        providerAccountId: channelBindings.providerAccountId,
        count: sql<number>`count(*)`,
      })
      .from(channelBindings)
      .groupBy(channelBindings.providerAccountId)
      .all();
    const countByAccount = new Map<string, number>();
    for (const row of bindingCounts) {
      countByAccount.set(row.providerAccountId, Number(row.count));
    }

    const accounts = accountRows.map((row) =>
      runtime.providers.sanitizeAccountRow(row, countByAccount.get(row.id) ?? 0),
    );
    let enabledProviders = 0;
    const byType: Record<string, { total: number; enabled: number }> = {
      qq_official: { total: 0, enabled: 0 },
      telegram: { total: 0, enabled: 0 },
    };
    for (const acc of accounts) {
      if (acc.enabled) enabledProviders += 1;
      const bucket = byType[acc.providerType] ?? { total: 0, enabled: 0 };
      bucket.total += 1;
      if (acc.enabled) bucket.enabled += 1;
      byType[acc.providerType] = bucket;
    }

    const aliasRows = runtime.db.db
      .select({ enabled: channelAliases.enabled })
      .from(channelAliases)
      .all();
    const bindingRows = runtime.db.db
      .select({
        providerAccountId: channelBindings.providerAccountId,
        targetType: channelBindings.targetType,
        targetId: channelBindings.targetId,
        targetLabel: channelBindings.targetLabel,
        enabled: channelBindings.enabled,
        accountEnabled: providerAccounts.enabled,
      })
      .from(channelBindings)
      .innerJoin(providerAccounts, eq(channelBindings.providerAccountId, providerAccounts.id))
      .all();

    const targetLabelByKey = new Map<string, string>();
    let activeBindings = 0;
    for (const row of bindingRows) {
      if (row.enabled && row.accountEnabled) activeBindings += 1;
      if (row.targetLabel && row.targetLabel.trim().length > 0) {
        const key = `${row.providerAccountId}:${row.targetType}:${row.targetId}`;
        if (!targetLabelByKey.has(key)) {
          targetLabelByKey.set(key, row.targetLabel.trim());
        }
      }
    }

    const statusCounts = runtime.db.db
      .select({
        status: deliveryJobs.status,
        count: sql<number>`count(*)`,
      })
      .from(deliveryJobs)
      .groupBy(deliveryJobs.status)
      .all();

    const deliveries = {
      deliveredToday: 0,
      totalDelivered: 0,
      pending: 0,
      processing: 0,
      retrying: 0,
      deadLetter: 0,
    };
    for (const row of statusCounts) {
      const count = Number(row.count);
      if (row.status === 'pending') deliveries.pending = count;
      else if (row.status === 'processing') deliveries.processing = count;
      else if (row.status === 'retrying') deliveries.retrying = count;
      else if (row.status === 'delivered') deliveries.totalDelivered = count;
      else if (row.status === 'dead_letter') deliveries.deadLetter = count;
    }

    const deliveredTodayRow = runtime.db.db
      .select({ count: sql<number>`count(*)` })
      .from(deliveryJobs)
      .where(
        and(eq(deliveryJobs.status, 'delivered'), gte(deliveryJobs.deliveredAt, todayStartIso)),
      )
      .get();
    deliveries.deliveredToday = Number(deliveredTodayRow?.count ?? 0);

    const quotaRows = runtime.db.db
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
      .where(eq(quotaCounters.quotaDate, quotaDate))
      .orderBy(desc(quotaCounters.sentCount), asc(quotaCounters.providerAccountId))
      .all();

    const quotas = quotaRows.map((row) => ({
      ...row,
      targetLabel:
        targetLabelByKey.get(`${row.providerAccountId}:${row.targetType}:${row.targetId}`) ?? null,
    }));

    return c.json({
      ok: true,
      date: quotaDate,
      providers: {
        total: accounts.length,
        enabled: enabledProviders,
        disabled: accounts.length - enabledProviders,
        byType,
        accounts,
      },
      channels: {
        total: aliasRows.length,
        enabled: aliasRows.filter((row) => row.enabled).length,
        totalBindings: bindingRows.length,
        activeBindings,
      },
      deliveries,
      quotas,
      settings: {
        defaultProxyUrl: settings.defaultProxyUrl,
        qqDailyQuotaLimit: settings.qqDailyQuotaLimit,
        qqDailyQuotaWarningThreshold: settings.qqDailyQuotaWarningThreshold,
      },
    });
  });

  // ---------------------------------------------------------------------------
  // Deliveries, Dead-Letter Queue (DLQ) & Manual Redrive
  // ---------------------------------------------------------------------------
  app.get('/api/deliveries', (c) => {
    const statusParam = c.req.query('status');
    const channelAliasParam = c.req.query('channelAlias');
    const providerAccountIdParam = c.req.query('providerAccountId');
    const providerTypeParam = c.req.query('providerType');
    const dispatchIdParam = c.req.query('dispatchId');
    const limit = parseIntegerQuery(
      c.req.query('limit'),
      PAGINATION_DEFAULTS.deliveriesLimit,
      1,
      PAGINATION_DEFAULTS.deliveriesMaxLimit,
    );
    const offset = parseIntegerQuery(
      c.req.query('offset'),
      0,
      0,
      PAGINATION_DEFAULTS.deliveriesMaxOffset,
    );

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
    const parsedProviderType = pushProviderTypeSchema.safeParse(row.providerType);
    const diagnostic =
      parsedProviderType.success && row.lastError
        ? translatePersistedDeliveryError({
            providerType: parsedProviderType.data,
            lastError: row.lastError,
            lastErrorCode: row.lastErrorCode,
            retryable: row.status === 'retrying',
          })
        : null;
    return c.json({ ok: true, delivery: row, diagnostic });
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
    const token = runtime.secrets.internalApiToken;
    return c.json({
      ok: true,
      settings,
      runtime: {
        mode: runtime.secrets.mode,
        internalApiTokenConfigured: token.length > 0,
        internalApiTokenPreview: token.length > 0 ? maskSecretToken(token) : null,
        canChangePassword: runtime.secrets.changeAdminPassword !== undefined,
        canRotateInternalToken: runtime.secrets.rotateInternalApiToken !== undefined,
      },
    });
  });

  app.post('/api/settings/internal-token/reveal', (c) => {
    const token = runtime.secrets.internalApiToken;
    return c.json({
      ok: true,
      internalApiToken: token,
      internalApiTokenPreview: maskSecretToken(token),
    });
  });

  app.post('/api/settings/internal-token/verify', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = verifyInternalTokenSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Token is required' }, 400);
    }
    const matched = constantTimeEqual(parsed.data.token.trim(), runtime.secrets.internalApiToken);
    return c.json({ ok: true, matched });
  });

  app.post('/api/settings/internal-token/rotate', (c) => {
    if (!runtime.secrets.rotateInternalApiToken) {
      return c.json(
        {
          ok: false,
          error:
            'Internal API token rotation is managed via environment variables in production mode',
        },
        400,
      );
    }
    const nextToken = runtime.secrets.rotateInternalApiToken();
    return c.json({
      ok: true,
      internalApiToken: nextToken,
      internalApiTokenPreview: maskSecretToken(nextToken),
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
