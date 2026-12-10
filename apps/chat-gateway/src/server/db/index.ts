import { randomUUID } from 'node:crypto';
import { buildEmbeddedMigrations, openSqliteDatabase, type SqliteDatabaseHandle } from '@mg/shared';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import initSql from './migrations/0000_init.sql' with { type: 'text' };
import journal from './migrations/meta/_journal.json';
import { chatGatewaySchema, quotaCounters, systemSettings, type ChatGatewaySchema } from './schema';

export const CHAT_GATEWAY_MIGRATIONS = buildEmbeddedMigrations(journal, {
  '0000_init': initSql,
});

export type ChatGatewayDbHandle = SqliteDatabaseHandle<ChatGatewaySchema>;

export const DEFAULT_QQ_DAILY_QUOTA_LIMIT = 1000;
export const DEFAULT_QQ_DAILY_QUOTA_WARNING_THRESHOLD = 800;
export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;

export const SETTING_KEYS = {
  defaultProxyUrl: 'default_proxy_url',
  qqDailyQuotaLimit: 'qq_daily_quota_limit',
  qqDailyQuotaWarningThreshold: 'qq_daily_quota_warning_threshold',
  httpTimeoutMs: 'http_timeout_ms',
} as const;

export const httpProxyUrlSchema = z
  .string()
  .trim()
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { error: 'Proxy URL must be a valid http:// or https:// URL' },
  );

export const gatewaySettingsSchema = z
  .object({
    defaultProxyUrl: httpProxyUrlSchema.nullable(),
    qqDailyQuotaLimit: z.number().int().min(1).max(1_000_000),
    qqDailyQuotaWarningThreshold: z.number().int().min(1).max(1_000_000),
    httpTimeoutMs: z.number().int().min(1000).max(120_000),
  })
  .refine((val) => val.qqDailyQuotaWarningThreshold <= val.qqDailyQuotaLimit, {
    error: 'qqDailyQuotaWarningThreshold must not exceed qqDailyQuotaLimit',
    path: ['qqDailyQuotaWarningThreshold'],
  });

export type GatewaySettings = z.infer<typeof gatewaySettingsSchema>;

export const gatewaySettingsPatchSchema = z.object({
  defaultProxyUrl: z.union([httpProxyUrlSchema, z.literal(''), z.null()]).optional(),
  qqDailyQuotaLimit: z.number().int().min(1).max(1_000_000).optional(),
  qqDailyQuotaWarningThreshold: z.number().int().min(1).max(1_000_000).optional(),
  httpTimeoutMs: z.number().int().min(1000).max(120_000).optional(),
});

export type GatewaySettingsPatch = z.infer<typeof gatewaySettingsPatchSchema>;

export const DEFAULT_GATEWAY_SETTINGS: GatewaySettings = {
  defaultProxyUrl: null,
  qqDailyQuotaLimit: DEFAULT_QQ_DAILY_QUOTA_LIMIT,
  qqDailyQuotaWarningThreshold: DEFAULT_QQ_DAILY_QUOTA_WARNING_THRESHOLD,
  httpTimeoutMs: DEFAULT_HTTP_TIMEOUT_MS,
};

export function openChatGatewayDatabase(dbPath: string): ChatGatewayDbHandle {
  return openSqliteDatabase({
    path: dbPath,
    schema: chatGatewaySchema,
    migrations: {
      migrations: CHAT_GATEWAY_MIGRATIONS,
    },
  });
}

function parseSettingJson<T>(raw: string | undefined, schema: z.ZodType<T>, fallback: T): T {
  if (raw === undefined) return fallback;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

export function readGatewaySettings(handle: ChatGatewayDbHandle): GatewaySettings {
  const rows = handle.db.select().from(systemSettings).all();
  const byKey = new Map<string, string>();
  for (const row of rows) {
    byKey.set(row.key, row.valueJson);
  }

  const defaultProxyUrl = parseSettingJson(
    byKey.get(SETTING_KEYS.defaultProxyUrl),
    httpProxyUrlSchema.nullable(),
    DEFAULT_GATEWAY_SETTINGS.defaultProxyUrl,
  );
  const qqDailyQuotaLimit = parseSettingJson(
    byKey.get(SETTING_KEYS.qqDailyQuotaLimit),
    z.number().int().min(1).max(1_000_000),
    DEFAULT_GATEWAY_SETTINGS.qqDailyQuotaLimit,
  );
  const rawWarningThreshold = parseSettingJson(
    byKey.get(SETTING_KEYS.qqDailyQuotaWarningThreshold),
    z.number().int().min(1).max(1_000_000),
    DEFAULT_GATEWAY_SETTINGS.qqDailyQuotaWarningThreshold,
  );
  const httpTimeoutMs = parseSettingJson(
    byKey.get(SETTING_KEYS.httpTimeoutMs),
    z.number().int().min(1000).max(120_000),
    DEFAULT_GATEWAY_SETTINGS.httpTimeoutMs,
  );

  return {
    defaultProxyUrl,
    qqDailyQuotaLimit,
    qqDailyQuotaWarningThreshold: Math.min(rawWarningThreshold, qqDailyQuotaLimit),
    httpTimeoutMs,
  };
}

export function updateGatewaySettings(
  handle: ChatGatewayDbHandle,
  patch: GatewaySettingsPatch,
  nowMs = Date.now(),
): GatewaySettings {
  const current = readGatewaySettings(handle);
  const normalizedProxy =
    patch.defaultProxyUrl === undefined
      ? current.defaultProxyUrl
      : patch.defaultProxyUrl === '' || patch.defaultProxyUrl === null
        ? null
        : patch.defaultProxyUrl;

  const next = gatewaySettingsSchema.parse({
    defaultProxyUrl: normalizedProxy,
    qqDailyQuotaLimit: patch.qqDailyQuotaLimit ?? current.qqDailyQuotaLimit,
    qqDailyQuotaWarningThreshold:
      patch.qqDailyQuotaWarningThreshold ?? current.qqDailyQuotaWarningThreshold,
    httpTimeoutMs: patch.httpTimeoutMs ?? current.httpTimeoutMs,
  });

  const nowIso = new Date(nowMs).toISOString();
  const entries: readonly [string, unknown][] = [
    [SETTING_KEYS.defaultProxyUrl, next.defaultProxyUrl],
    [SETTING_KEYS.qqDailyQuotaLimit, next.qqDailyQuotaLimit],
    [SETTING_KEYS.qqDailyQuotaWarningThreshold, next.qqDailyQuotaWarningThreshold],
    [SETTING_KEYS.httpTimeoutMs, next.httpTimeoutMs],
  ];

  const tx = handle.client.transaction(() => {
    for (const [key, value] of entries) {
      handle.db
        .insert(systemSettings)
        .values({
          key,
          valueJson: JSON.stringify(value),
          updatedAt: nowIso,
        })
        .onConflictDoUpdate({
          target: systemSettings.key,
          set: {
            valueJson: JSON.stringify(value),
            updatedAt: nowIso,
          },
        })
        .run();
    }
  });
  tx();

  return next;
}

const CHINA_STANDARD_TIME_OFFSET_MS = 8 * 60 * 60 * 1000;

/**
 * Formats a UTC millisecond timestamp as `YYYY-MM-DD` in UTC+8 (Asia/Shanghai),
 * matching Tencent QQ Open Platform's daily proactive message quota reset window.
 */
export function formatChinaQuotaDate(nowMs: number): string {
  return new Date(nowMs + CHINA_STANDARD_TIME_OFFSET_MS).toISOString().slice(0, 10);
}

export interface QuotaRecordInput {
  providerAccountId: string;
  providerType: string;
  targetType: string;
  targetId: string;
  dailyLimit: number;
  warningThreshold: number;
  nowMs?: number;
}

export interface QuotaRecordResult {
  id: string;
  providerAccountId: string;
  providerType: string;
  targetType: string;
  targetId: string;
  quotaDate: string;
  sentCount: number;
  dailyLimit: number;
  warningThreshold: number;
  warningTriggered: boolean;
  updatedAt: string;
}

/**
 * Atomically increments the daily per-account, per-target delivery counter and evaluates the warning flag.
 */
export function incrementDailyQuotaCounter(
  handle: ChatGatewayDbHandle,
  input: QuotaRecordInput,
): QuotaRecordResult {
  const nowMs = input.nowMs ?? Date.now();
  const quotaDate = formatChinaQuotaDate(nowMs);
  const nowIso = new Date(nowMs).toISOString();
  const effectiveThreshold = Math.min(input.warningThreshold, input.dailyLimit);

  const tx = handle.client.transaction((): QuotaRecordResult => {
    const existing = handle.db
      .select()
      .from(quotaCounters)
      .where(
        and(
          eq(quotaCounters.providerAccountId, input.providerAccountId),
          eq(quotaCounters.targetType, input.targetType),
          eq(quotaCounters.targetId, input.targetId),
          eq(quotaCounters.quotaDate, quotaDate),
        ),
      )
      .get();

    if (!existing) {
      const id = randomUUID();
      const sentCount = 1;
      const warningTriggered = sentCount >= effectiveThreshold;
      handle.db
        .insert(quotaCounters)
        .values({
          id,
          providerAccountId: input.providerAccountId,
          providerType: input.providerType,
          targetType: input.targetType,
          targetId: input.targetId,
          quotaDate,
          sentCount,
          dailyLimit: input.dailyLimit,
          warningThreshold: effectiveThreshold,
          warningTriggered,
          updatedAt: nowIso,
        })
        .run();

      return {
        id,
        providerAccountId: input.providerAccountId,
        providerType: input.providerType,
        targetType: input.targetType,
        targetId: input.targetId,
        quotaDate,
        sentCount,
        dailyLimit: input.dailyLimit,
        warningThreshold: effectiveThreshold,
        warningTriggered,
        updatedAt: nowIso,
      };
    }

    const sentCount = existing.sentCount + 1;
    const warningTriggered = sentCount >= effectiveThreshold;
    handle.db
      .update(quotaCounters)
      .set({
        sentCount,
        dailyLimit: input.dailyLimit,
        warningThreshold: effectiveThreshold,
        warningTriggered,
        updatedAt: nowIso,
      })
      .where(eq(quotaCounters.id, existing.id))
      .run();

    return {
      id: existing.id,
      providerAccountId: existing.providerAccountId,
      providerType: existing.providerType,
      targetType: existing.targetType,
      targetId: existing.targetId,
      quotaDate: existing.quotaDate,
      sentCount,
      dailyLimit: input.dailyLimit,
      warningThreshold: effectiveThreshold,
      warningTriggered,
      updatedAt: nowIso,
    };
  });

  return tx();
}

export * from './schema';
