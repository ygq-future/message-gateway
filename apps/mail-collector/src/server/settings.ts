import { decryptSecret, encryptSecret } from '@mg/shared';
import { eq } from 'drizzle-orm';
import { MAIL_SETTINGS_DEFAULTS } from '../defaults';
import type { MailCollectorDbHandle } from './db';
import { systemSettings } from './db/schema';

export const HUB_BASE_URL_SETTING_KEY = 'hub.baseUrl';
export const HUB_INTERNAL_TOKEN_SETTING_KEY = 'hub.internalTokenEnc';

const TOKEN_AAD = 'mail-collector:hub-internal-token';

export class CollectorSettingValidationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CollectorSettingValidationError';
  }
}

export function readSetting(handle: MailCollectorDbHandle, key: string): unknown {
  const row = handle.db.select().from(systemSettings).where(eq(systemSettings.key, key)).get();
  if (!row) return undefined;
  try {
    return JSON.parse(row.valueJson);
  } catch {
    return undefined;
  }
}

export function writeSetting(
  handle: MailCollectorDbHandle,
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

export function normalizeHubBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw new CollectorSettingValidationError('Webhook Hub URL is not a valid URL', { cause: err });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new CollectorSettingValidationError('Webhook Hub URL must use http or https');
  }
  return trimmed;
}

export function getStoredHubBaseUrl(handle: MailCollectorDbHandle): string | undefined {
  const value = readSetting(handle, HUB_BASE_URL_SETTING_KEY);
  if (typeof value !== 'string') return undefined;
  try {
    return normalizeHubBaseUrl(value);
  } catch {
    return undefined;
  }
}

export function setHubBaseUrl(
  handle: MailCollectorDbHandle,
  baseUrl: string,
  nowMs = Date.now(),
): string {
  const normalized = normalizeHubBaseUrl(baseUrl);
  writeSetting(handle, HUB_BASE_URL_SETTING_KEY, normalized, nowMs);
  return normalized;
}

export function resolveHubBaseUrl(
  handle: MailCollectorDbHandle,
  fallback: string = MAIL_SETTINGS_DEFAULTS.hubBaseUrl,
): string {
  return getStoredHubBaseUrl(handle) ?? fallback;
}

export function getStoredHubInternalToken(
  handle: MailCollectorDbHandle,
  encryptKey: string,
): string | undefined {
  const value = readSetting(handle, HUB_INTERNAL_TOKEN_SETTING_KEY);
  if (typeof value !== 'string' || value.length === 0) return undefined;
  try {
    const decrypted = decryptSecret(value, encryptKey, TOKEN_AAD).trim();
    return decrypted.length > 0 ? decrypted : undefined;
  } catch {
    return undefined;
  }
}

export function hasStoredHubInternalToken(handle: MailCollectorDbHandle): boolean {
  return readSetting(handle, HUB_INTERNAL_TOKEN_SETTING_KEY) !== undefined;
}

/**
 * Persists an optional Hub internal token override. Passing `null` clears the override so the
 * runtime-provisioned `INTERNAL_API_TOKEN` is used again.
 */
export function setHubInternalToken(
  handle: MailCollectorDbHandle,
  token: string | null,
  encryptKey: string,
  nowMs = Date.now(),
): void {
  if (token === null) {
    handle.db
      .delete(systemSettings)
      .where(eq(systemSettings.key, HUB_INTERNAL_TOKEN_SETTING_KEY))
      .run();
    return;
  }
  const trimmed = token.trim();
  if (trimmed.length === 0) {
    throw new CollectorSettingValidationError('Internal API token must not be blank');
  }
  writeSetting(
    handle,
    HUB_INTERNAL_TOKEN_SETTING_KEY,
    encryptSecret(trimmed, encryptKey, TOKEN_AAD),
    nowMs,
  );
}

export function resolveHubInternalToken(
  handle: MailCollectorDbHandle,
  encryptKey: string,
  fallback: string,
): string {
  return getStoredHubInternalToken(handle, encryptKey) ?? fallback;
}
