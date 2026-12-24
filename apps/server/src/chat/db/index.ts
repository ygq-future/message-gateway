import { randomUUID } from 'node:crypto';
import {
  decryptStoredProxyUrl,
  httpProxyUrlSchema,
  openSqliteDatabase,
  readGlobalProxyUrl,
  type SqliteDatabaseHandle,
} from '@mg/shared';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { DATABASE_MIGRATIONS, DATABASE_MIGRATIONS_TABLE } from '../../db';
import { HTTP_DEFAULTS, HTTP_LIMITS, QUOTA_DEFAULTS, QUOTA_LIMITS } from '../defaults';
import { providerAccountProxyAad } from '../providers/types';
import {
  chatGatewaySchema,
  providerAccounts,
  quotaCounters,
  systemSettings,
  type ChatGatewaySchema,
} from './schema';

export type ChatGatewayDbHandle = SqliteDatabaseHandle<ChatGatewaySchema>;

export const SETTING_KEYS = {
  defaultProxyUrl: 'default_proxy_url',
  qqDailyQuotaLimit: 'qq_daily_quota_limit',
  qqDailyQuotaWarningThreshold: 'qq_daily_quota_warning_threshold',
  httpTimeoutMs: 'http_timeout_ms',
} as const;

export { httpProxyUrlSchema };

export const quotaDailyLimitSchema = z
  .number()
  .int()
  .min(QUOTA_LIMITS.minDailyLimit)
  .max(QUOTA_LIMITS.maxDailyLimit);

const httpTimeoutMsSchema = z
  .number()
  .int()
  .min(HTTP_LIMITS.minTimeoutMs)
  .max(HTTP_LIMITS.maxTimeoutMs);

export const gatewaySettingsSchema = z
  .object({
    defaultProxyUrl: httpProxyUrlSchema.nullable(),
    qqDailyQuotaLimit: quotaDailyLimitSchema,
    qqDailyQuotaWarningThreshold: quotaDailyLimitSchema,
    httpTimeoutMs: httpTimeoutMsSchema,
  })
  .refine((val) => val.qqDailyQuotaWarningThreshold <= val.qqDailyQuotaLimit, {
    error: 'qqDailyQuotaWarningThreshold must not exceed qqDailyQuotaLimit',
    path: ['qqDailyQuotaWarningThreshold'],
  });

export type GatewaySettings = z.infer<typeof gatewaySettingsSchema>;

export const gatewaySettingsPatchSchema = z
  .object({
    qqDailyQuotaLimit: quotaDailyLimitSchema.optional(),
    qqDailyQuotaWarningThreshold: quotaDailyLimitSchema.optional(),
    httpTimeoutMs: httpTimeoutMsSchema.optional(),
  })
  .strict();

export type GatewaySettingsPatch = z.infer<typeof gatewaySettingsPatchSchema>;

export const DEFAULT_GATEWAY_SETTINGS: GatewaySettings = {
  defaultProxyUrl: null,
  qqDailyQuotaLimit: QUOTA_DEFAULTS.qqDailyLimit,
  qqDailyQuotaWarningThreshold: QUOTA_DEFAULTS.qqWarningThreshold,
  httpTimeoutMs: HTTP_DEFAULTS.timeoutMs,
};

export function openChatGatewayDatabase(dbPath: string): ChatGatewayDbHandle {
  return openSqliteDatabase({
    path: dbPath,
    schema: chatGatewaySchema,
    migrations: {
      migrations: DATABASE_MIGRATIONS,
      migrationsTable: DATABASE_MIGRATIONS_TABLE,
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

export function readGatewaySettings(
  handle: ChatGatewayDbHandle,
  encryptKey?: string,
): GatewaySettings {
  const rows = handle.db.select().from(systemSettings).all();
  const byKey = new Map<string, string>();
  for (const row of rows) {
    byKey.set(row.key, row.valueJson);
  }

  // The global proxy lives in the single Hub-owned setting; the legacy chat-local key is only
  // read during startup convergence and never saved here.
  const defaultProxyUrl = readGlobalProxyUrl(handle.client, encryptKey);
  const qqDailyQuotaLimit = parseSettingJson(
    byKey.get(SETTING_KEYS.qqDailyQuotaLimit),
    quotaDailyLimitSchema,
    DEFAULT_GATEWAY_SETTINGS.qqDailyQuotaLimit,
  );
  const rawWarningThreshold = parseSettingJson(
    byKey.get(SETTING_KEYS.qqDailyQuotaWarningThreshold),
    quotaDailyLimitSchema,
    DEFAULT_GATEWAY_SETTINGS.qqDailyQuotaWarningThreshold,
  );
  const httpTimeoutMs = parseSettingJson(
    byKey.get(SETTING_KEYS.httpTimeoutMs),
    httpTimeoutMsSchema,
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
  encryptKey?: string,
): GatewaySettings {
  const current = readGatewaySettings(handle, encryptKey);
  const next = gatewaySettingsSchema.parse({
    defaultProxyUrl: current.defaultProxyUrl,
    qqDailyQuotaLimit: patch.qqDailyQuotaLimit ?? current.qqDailyQuotaLimit,
    qqDailyQuotaWarningThreshold:
      patch.qqDailyQuotaWarningThreshold ?? current.qqDailyQuotaWarningThreshold,
    httpTimeoutMs: patch.httpTimeoutMs ?? current.httpTimeoutMs,
  });

  const nowIso = new Date(nowMs).toISOString();
  const entries: readonly [string, unknown][] = [
    [SETTING_KEYS.qqDailyQuotaLimit, next.qqDailyQuotaLimit],
    [SETTING_KEYS.qqDailyQuotaWarningThreshold, next.qqDailyQuotaWarningThreshold],
    [SETTING_KEYS.httpTimeoutMs, next.httpTimeoutMs],
  ];

  const tx = handle.client.transaction(() => {
    for (const [key, value] of entries) {
      const valueJson = JSON.stringify(value);
      const existing = handle.db
        .select({ valueJson: systemSettings.valueJson })
        .from(systemSettings)
        .where(eq(systemSettings.key, key))
        .get();
      if (existing && existing.valueJson === valueJson) continue;
      handle.db
        .insert(systemSettings)
        .values({
          key,
          valueJson,
          updatedAt: nowIso,
        })
        .onConflictDoUpdate({
          target: systemSettings.key,
          set: {
            valueJson,
            updatedAt: nowIso,
          },
        })
        .run();
    }
  });
  tx();

  return next;
}

const QUOTA_RESET_OFFSET_MS = QUOTA_DEFAULTS.resetOffsetMinutes * 60 * 1000;

/**
 * Formats a UTC millisecond timestamp as `YYYY-MM-DD` in UTC+8 (Asia/Shanghai),
 * matching Tencent QQ Open Platform's daily proactive message quota reset window.
 */
export function formatChinaQuotaDate(nowMs: number): string {
  return new Date(nowMs + QUOTA_RESET_OFFSET_MS).toISOString().slice(0, 10);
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

export function listChatCustomProxies(
  handle: ChatGatewayDbHandle,
  encryptKey: string,
): Array<{ url: string; source: string }> {
  const rows = handle.db
    .select({
      id: providerAccounts.id,
      name: providerAccounts.name,
      proxyMode: providerAccounts.proxyMode,
      proxyUrl: providerAccounts.proxyUrl,
    })
    .from(providerAccounts)
    .where(eq(providerAccounts.enabled, true))
    .all();
  const refs: Array<{ url: string; source: string }> = [];
  for (const row of rows) {
    if (row.proxyMode !== 'custom' || !row.proxyUrl) continue;
    const plain = decryptStoredProxyUrl(row.proxyUrl, encryptKey, providerAccountProxyAad(row.id));
    if (plain) refs.push({ url: plain, source: `chat:${row.name}` });
  }
  return refs;
}

export * from './schema';
