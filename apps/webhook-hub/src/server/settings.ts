import { eq } from 'drizzle-orm';
import type { WebhookHubDbHandle } from './db';
import { systemSettings } from './db/schema';

export const GATEWAY_BASE_URL_SETTING_KEY = 'gateway.baseUrl';
export const AUDIT_RETENTION_SETTING_KEY = 'audit.retentionDays';
export const AUDIT_RETENTION_OPTIONS = [7, 30, 90] as const;
export const DEFAULT_AUDIT_RETENTION_DAYS = 30;
export const DEFAULT_GATEWAY_BASE_URL = 'http://127.0.0.1:3200';

export class SettingValidationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SettingValidationError';
  }
}

function readSetting(handle: WebhookHubDbHandle, key: string): unknown {
  const row = handle.db.select().from(systemSettings).where(eq(systemSettings.key, key)).get();
  if (!row) return undefined;
  try {
    return JSON.parse(row.valueJson);
  } catch {
    return undefined;
  }
}

function writeSetting(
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

export function normalizeGatewayBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new SettingValidationError('Gateway URL must be an http(s) URL');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw new SettingValidationError('Gateway URL is not a valid URL', { cause: err });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SettingValidationError('Gateway URL must use http or https');
  }
  return trimmed;
}

export function getStoredGatewayBaseUrl(handle: WebhookHubDbHandle): string | undefined {
  const value = readSetting(handle, GATEWAY_BASE_URL_SETTING_KEY);
  if (typeof value !== 'string') return undefined;
  try {
    return normalizeGatewayBaseUrl(value);
  } catch {
    return undefined;
  }
}

export function setGatewayBaseUrl(
  handle: WebhookHubDbHandle,
  baseUrl: string,
  nowMs = Date.now(),
): string {
  const normalized = normalizeGatewayBaseUrl(baseUrl);
  writeSetting(handle, GATEWAY_BASE_URL_SETTING_KEY, normalized, nowMs);
  return normalized;
}

export function resolveGatewayBaseUrl(
  handle: WebhookHubDbHandle,
  fallback = DEFAULT_GATEWAY_BASE_URL,
): string {
  return getStoredGatewayBaseUrl(handle) ?? fallback;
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
