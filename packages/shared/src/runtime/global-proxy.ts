import type { Database } from 'bun:sqlite';
import {
  GLOBAL_PROXY_SETTING_KEY,
  GLOBAL_PROXY_SETTINGS_TABLE,
  normalizeHttpProxyUrl,
} from '../proxy';
import { decryptSecret, encryptSecret } from '../security/crypto';

export const GLOBAL_PROXY_AAD = 'mg:global-proxy:v1';
export const ENCRYPTED_PROXY_PREFIX = 'enc:';

/**
 * Encrypts a proxy URL for SQLite storage using AES-256-GCM. Already-encrypted `enc:...` values
 * pass through unchanged.
 */
export function encryptStoredProxyUrl(
  rawUrl: string | null | undefined,
  encryptKey: string,
  aad: string,
): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith(ENCRYPTED_PROXY_PREFIX)) return trimmed;
  return `${ENCRYPTED_PROXY_PREFIX}${encryptSecret(trimmed, encryptKey, aad)}`;
}

/**
 * Decrypts an `enc:...` proxy URL from SQLite. Plaintext legacy rows pass through unchanged so
 * existing databases continue working transparently until rewritten.
 */
export function decryptStoredProxyUrl(
  stored: string | null | undefined,
  encryptKey: string | undefined,
  aad: string,
): string | null {
  if (!stored) return null;
  const trimmed = stored.trim();
  if (trimmed.length === 0) return null;
  if (!trimmed.startsWith(ENCRYPTED_PROXY_PREFIX)) return trimmed;
  if (!encryptKey) return null;
  try {
    return decryptSecret(trimmed.slice(ENCRYPTED_PROXY_PREFIX.length), encryptKey, aad);
  } catch {
    return null;
  }
}

function tableExists(client: Database, table: string): boolean {
  const row = client
    .query<{ name: string }, [string]>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .get(table);
  return row !== null;
}

/**
 * Reads the raw persisted global proxy string from the single canonical settings row.
 * Returns null when the row is absent, unreadable or blank; an unusable non-blank URL is returned
 * as-is so callers that fail closed can reject it instead of silently connecting directly.
 */
export function readGlobalProxyRaw(client: Database, encryptKey?: string): string | null {
  if (!tableExists(client, GLOBAL_PROXY_SETTINGS_TABLE)) return null;
  const row = client
    .query<{ value_json: string }, [string]>(
      `SELECT value_json FROM "${GLOBAL_PROXY_SETTINGS_TABLE}" WHERE key = ?`,
    )
    .get(GLOBAL_PROXY_SETTING_KEY);
  if (!row) return null;
  try {
    const value: unknown = JSON.parse(row.value_json);
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    return decryptStoredProxyUrl(trimmed, encryptKey, GLOBAL_PROXY_AAD);
  } catch {
    return null;
  }
}

/** Validated global proxy URL, or null when unset/unusable. */
export function readGlobalProxyUrl(client: Database, encryptKey?: string): string | null {
  return normalizeHttpProxyUrl(readGlobalProxyRaw(client, encryptKey));
}

/** Persists the single global proxy source; blank or null clears it. */
export function writeGlobalProxyUrl(
  client: Database,
  raw: string | null | undefined,
  nowMs = Date.now(),
  encryptKey?: string,
): string | null {
  if (!tableExists(client, GLOBAL_PROXY_SETTINGS_TABLE)) {
    client.run(
      `CREATE TABLE IF NOT EXISTS "${GLOBAL_PROXY_SETTINGS_TABLE}" (
        key TEXT PRIMARY KEY NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    );
  }
  const normalized = raw === null || raw === undefined ? null : normalizeHttpProxyUrl(raw);
  const stored =
    normalized && encryptKey
      ? encryptStoredProxyUrl(normalized, encryptKey, GLOBAL_PROXY_AAD)
      : normalized;
  const updatedAt = new Date(nowMs).toISOString();
  client
    .query(
      `INSERT INTO "${GLOBAL_PROXY_SETTINGS_TABLE}" (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    )
    .run(GLOBAL_PROXY_SETTING_KEY, JSON.stringify(stored), updatedAt);
  return normalized;
}
