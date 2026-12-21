import { GLOBAL_PROXY_AAD, decryptStoredProxyUrl, encryptStoredProxyUrl } from '@mg/shared';
import { GLOBAL_PROXY_SETTING_KEY, normalizeHttpProxyUrl } from '@mg/shared/proxy';
import { eq } from 'drizzle-orm';
import {
  AUDIT_RETENTION_OPTIONS,
  DEFAULT_AUDIT_RETENTION_DAYS,
  DEFAULT_INTERNAL_MAIL_RETENTION_DAYS,
  INTERNAL_MAIL_RETENTION_DAYS_MAX,
  defaultGuardSettings,
} from '@mg/shared/contracts';
import { guardSettingsSchema, type GuardSettings } from '@mg/shared/contracts';
import type { WebhookHubDbHandle } from './db';
import { systemSettings } from './db/schema';

export const OUTBOUND_PROXY_SETTING_KEY = GLOBAL_PROXY_SETTING_KEY;
export const AUDIT_RETENTION_SETTING_KEY = 'audit.retentionDays';
export const GUARD_SETTINGS_SETTING_KEY = 'guard.settings';
export const INTERNAL_MAIL_RETAIN_RAW_SETTING_KEY = 'internalMail.retainRawPayload';
export const INTERNAL_MAIL_RETENTION_DAYS_SETTING_KEY = 'internalMail.rawRetentionDays';
export interface InternalMailRetention {
  retainRawPayload: boolean;
  rawRetentionDays: number;
  sourceSpecific?: boolean;
}

export class SettingValidationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SettingValidationError';
  }
}

export function readSetting(handle: WebhookHubDbHandle, key: string): unknown {
  const row = handle.db.select().from(systemSettings).where(eq(systemSettings.key, key)).get();
  if (!row) return undefined;
  try {
    return JSON.parse(row.valueJson);
  } catch {
    return undefined;
  }
}

export function writeSetting(
  handle: WebhookHubDbHandle,
  key: string,
  value: unknown,
  nowMs: number,
): void {
  const updatedAt = new Date(nowMs).toISOString();
  const valueJson = JSON.stringify(value);
  handle.db
    .insert(systemSettings)
    .values({ key, valueJson, updatedAt })
    .onConflictDoUpdate({ target: systemSettings.key, set: { valueJson, updatedAt } })
    .run();
}

/** Accepts only absolute http(s) proxy URLs; empty means "no proxy". */
export function normalizeProxyUrl(raw: string): string {
  const normalized = normalizeHttpProxyUrl(raw);
  if (normalized === null) {
    throw new SettingValidationError('Proxy URL must be a valid http or https URL');
  }
  return normalized;
}

/** Persisted global outbound proxy; absent, empty or unreadable rows mean a direct connection. */
export function getDefaultProxyUrl(handle: WebhookHubDbHandle, encryptKey?: string): string | null {
  const value = readSetting(handle, OUTBOUND_PROXY_SETTING_KEY);
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  const decrypted = decryptStoredProxyUrl(value, encryptKey, GLOBAL_PROXY_AAD);
  if (!decrypted) return null;
  try {
    return normalizeProxyUrl(decrypted);
  } catch {
    return null;
  }
}

/** Stores the global proxy encrypted when `encryptKey` is provided; `null` or blank clears it. */
export function setDefaultProxyUrl(
  handle: WebhookHubDbHandle,
  raw: string | null,
  nowMs = Date.now(),
  encryptKey?: string,
): string | null {
  const normalized = raw === null || raw.trim().length === 0 ? null : normalizeProxyUrl(raw);
  const stored =
    normalized && encryptKey
      ? encryptStoredProxyUrl(normalized, encryptKey, GLOBAL_PROXY_AAD)
      : normalized;
  writeSetting(handle, OUTBOUND_PROXY_SETTING_KEY, stored, nowMs);
  return normalized;
}

export function getAuditRetentionDays(handle: WebhookHubDbHandle): number {
  const value = readSetting(handle, AUDIT_RETENTION_SETTING_KEY);
  if (typeof value === 'number' && (AUDIT_RETENTION_OPTIONS as readonly number[]).includes(value)) {
    return value;
  }
  return DEFAULT_AUDIT_RETENTION_DAYS;
}

export function setAuditRetentionDays(
  handle: WebhookHubDbHandle,
  days: number,
  nowMs = Date.now(),
): number {
  if (!(AUDIT_RETENTION_OPTIONS as readonly number[]).includes(days)) {
    throw new SettingValidationError(
      `Audit retention must be one of ${AUDIT_RETENTION_OPTIONS.join(', ')} days`,
    );
  }
  writeSetting(handle, AUDIT_RETENTION_SETTING_KEY, days, nowMs);
  return days;
}

/**
 * Raw-payload retention for internal Mail Collector events is isolated from external source keys:
 * an external source that happens to share `sourceKey` can never change mail privacy behaviour.
 */
export function getInternalMailRetention(
  handle: WebhookHubDbHandle,
  sourceKey?: string,
): InternalMailRetention {
  const retainRawPayload = readSetting(handle, INTERNAL_MAIL_RETAIN_RAW_SETTING_KEY);
  if (retainRawPayload === undefined) {
    const policies = readSetting(handle, 'internalMail.sourceRetention');
    if (policies && typeof policies === 'object') {
      if (sourceKey === undefined)
        return {
          sourceSpecific: true,
          retainRawPayload: false,
          rawRetentionDays: DEFAULT_INTERNAL_MAIL_RETENTION_DAYS,
        };
      const days: unknown = Object.hasOwn(policies, sourceKey)
        ? Reflect.get(policies, sourceKey)
        : undefined;
      if (
        typeof days === 'number' &&
        Number.isInteger(days) &&
        days >= 1 &&
        days <= INTERNAL_MAIL_RETENTION_DAYS_MAX
      ) {
        return { retainRawPayload: true, rawRetentionDays: days };
      }
      return { retainRawPayload: false, rawRetentionDays: DEFAULT_INTERNAL_MAIL_RETENTION_DAYS };
    }
  }
  const rawRetentionDays = readSetting(handle, INTERNAL_MAIL_RETENTION_DAYS_SETTING_KEY);
  const validDays =
    typeof rawRetentionDays === 'number' &&
    Number.isInteger(rawRetentionDays) &&
    rawRetentionDays >= 1 &&
    rawRetentionDays <= INTERNAL_MAIL_RETENTION_DAYS_MAX;
  return {
    retainRawPayload: retainRawPayload !== false,
    rawRetentionDays: validDays ? rawRetentionDays : DEFAULT_INTERNAL_MAIL_RETENTION_DAYS,
  };
}

export function setInternalMailRetention(
  handle: WebhookHubDbHandle,
  retention: InternalMailRetention,
  nowMs = Date.now(),
): InternalMailRetention {
  if (
    !Number.isInteger(retention.rawRetentionDays) ||
    retention.rawRetentionDays < 1 ||
    retention.rawRetentionDays > INTERNAL_MAIL_RETENTION_DAYS_MAX
  ) {
    throw new SettingValidationError(
      `Internal mail retention must be between 1 and ${INTERNAL_MAIL_RETENTION_DAYS_MAX} days`,
    );
  }
  handle.db.transaction((tx) => {
    const updatedAt = new Date(nowMs).toISOString();
    for (const [key, value] of [
      [INTERNAL_MAIL_RETAIN_RAW_SETTING_KEY, retention.retainRawPayload],
      [INTERNAL_MAIL_RETENTION_DAYS_SETTING_KEY, retention.rawRetentionDays],
    ] as const) {
      const valueJson = JSON.stringify(value);
      tx.insert(systemSettings)
        .values({ key, valueJson, updatedAt })
        .onConflictDoUpdate({ target: systemSettings.key, set: { valueJson, updatedAt } })
        .run();
    }
    tx.delete(systemSettings).where(eq(systemSettings.key, 'internalMail.sourceRetention')).run();
  });
  return retention;
}

/**
 * Reads persisted AstrLink Guard settings field by field so a schema revision never discards a
 * valid operator choice. Older rows may carry fields that no longer exist; only supported fields
 * survive, and any invalid field falls back to its own safe default. Bounds stay defined once, by
 * the shared schema.
 */
function readGuardSettings(value: unknown): GuardSettings {
  if (typeof value !== 'object' || value === null) return { ...defaultGuardSettings };
  const record = value as Record<string, unknown>;
  const { enabled, threshold, idleMs, skipLabels, remoteUrl } = guardSettingsSchema.shape;
  const parsedEnabled = enabled.safeParse(record.enabled);
  const parsedThreshold = threshold.safeParse(record.threshold);
  const parsedIdleMs = idleMs.safeParse(record.idleMs);
  const skipped = skipLabels.safeParse(record.skipLabels);
  const parsedRemoteUrl = remoteUrl.safeParse(record.remoteUrl);
  return {
    enabled: parsedEnabled.success ? parsedEnabled.data : defaultGuardSettings.enabled,
    threshold: parsedThreshold.success ? parsedThreshold.data : defaultGuardSettings.threshold,
    idleMs: parsedIdleMs.success ? parsedIdleMs.data : defaultGuardSettings.idleMs,
    ...(skipped.success && skipped.data ? { skipLabels: skipped.data } : {}),
    ...(parsedRemoteUrl.success && parsedRemoteUrl.data ? { remoteUrl: parsedRemoteUrl.data } : {}),
  };
}

/** Persisted AstrLink Guard settings; absent or unreadable rows use the safe defaults. */
export function getGuardSettings(handle: WebhookHubDbHandle): GuardSettings {
  return readGuardSettings(readSetting(handle, GUARD_SETTINGS_SETTING_KEY));
}

/** Writes only the current schema fields; removed settings never persist. */
export function setGuardSettings(
  handle: WebhookHubDbHandle,
  settings: GuardSettings,
  nowMs = Date.now(),
): GuardSettings {
  const parsed = guardSettingsSchema.parse(settings);
  writeSetting(handle, GUARD_SETTINGS_SETTING_KEY, parsed, nowMs);
  return parsed;
}
