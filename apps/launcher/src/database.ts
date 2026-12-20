import type { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  GLOBAL_PROXY_SETTINGS_TABLE,
  normalizeHttpProxyUrl,
  openSqliteDatabase,
  writeGlobalProxyUrl,
  type RuntimeSecrets,
} from '@mg/shared';
import {
  MAIL_COLLECTOR_SYSTEM_SETTINGS_TABLE,
  MAIL_PROXY_URL_SETTING_KEY,
  openMailCollectorDatabase,
} from '@mg/mail-collector';
import { openChatGatewayDatabase } from '@mg/chat-gateway';
import { openWebhookHubDatabase } from '../../webhook-hub/src/server/db';
import { OUTBOUND_PROXY_SETTING_KEY } from '../../webhook-hub/src/server/settings';

export const UNIFIED_DATABASE_FILENAME = 'message-gateway.db';

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function tableExists(client: Database, table: string): boolean {
  const row = client
    .query<{ name: string }, [string]>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .get(table);
  return row !== null;
}

const LEGACY_CHAT_PROXY_KEY = 'default_proxy_url';

function readLegacyProxyCandidate(
  client: Database,
  table: string,
  key: string,
): { url: string; updatedAt: string } | null {
  if (!tableExists(client, table)) return null;
  const row = client
    .query<{ value_json: string; updated_at: string }, [string]>(
      `SELECT value_json, updated_at FROM ${quoteIdentifier(table)} WHERE key = ?`,
    )
    .get(key);
  if (!row) return null;
  try {
    const value: unknown = JSON.parse(row.value_json);
    if (typeof value !== 'string') return null;
    const url = normalizeHttpProxyUrl(value);
    return url === null ? null : { url, updatedAt: row.updated_at };
  } catch {
    return null;
  }
}

function deleteSettingKey(client: Database, table: string, key: string): void {
  if (!tableExists(client, table)) return;
  client.query(`DELETE FROM ${quoteIdentifier(table)} WHERE key = ?`).run(key);
}

/**
 * Collapses legacy mail/chat global proxy rows into the single Hub-owned setting. The existing
 * canonical value always wins; when absent or unusable, the newest valid legacy value is adopted.
 * Legacy rows are removed only after convergence so stale copies can never resurface.
 */
export function convergeProxySettings(client: Database): void {
  const canonicalRow = tableExists(client, GLOBAL_PROXY_SETTINGS_TABLE)
    ? client
        .query<{ value_json: string }, [string]>(
          `SELECT value_json FROM ${quoteIdentifier(GLOBAL_PROXY_SETTINGS_TABLE)} WHERE key = ?`,
        )
        .get(OUTBOUND_PROXY_SETTING_KEY)
    : null;
  let canonicalUrl: string | null = null;
  if (canonicalRow) {
    try {
      const value: unknown = JSON.parse(canonicalRow.value_json);
      if (typeof value === 'string') canonicalUrl = normalizeHttpProxyUrl(value);
    } catch {
      canonicalUrl = null;
    }
  }

  if (canonicalUrl === null) {
    const candidates = [
      readLegacyProxyCandidate(
        client,
        MAIL_COLLECTOR_SYSTEM_SETTINGS_TABLE,
        MAIL_PROXY_URL_SETTING_KEY,
      ),
      readLegacyProxyCandidate(client, 'chat_gateway_system_settings', LEGACY_CHAT_PROXY_KEY),
    ].filter((item): item is { url: string; updatedAt: string } => item !== null);
    candidates.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const chosen = candidates[0];
    if (chosen) writeGlobalProxyUrl(client, chosen.url);
  }

  deleteSettingKey(client, MAIL_COLLECTOR_SYSTEM_SETTINGS_TABLE, MAIL_PROXY_URL_SETTING_KEY);
  deleteSettingKey(client, 'chat_gateway_system_settings', LEGACY_CHAT_PROXY_KEY);

  // Legacy rows that pinned a per-account proxy URL before the explicit mode column existed keep
  // their pinned proxy instead of silently falling back to the global connection.
  if (tableExists(client, 'mail_accounts')) {
    client.run(
      "UPDATE mail_accounts SET proxy_mode = 'custom' WHERE proxy_mode = 'inherit' AND proxy_url IS NOT NULL AND trim(proxy_url) <> ''",
    );
  }
  if (tableExists(client, 'provider_accounts')) {
    client.run(
      "UPDATE provider_accounts SET proxy_mode = 'custom' WHERE proxy_mode = 'inherit' AND proxy_url IS NOT NULL AND trim(proxy_url) <> ''",
    );
  }
}

function ensureUnifiedMigrations(dbPath: string, secrets: RuntimeSecrets): void {
  const mail = openMailCollectorDatabase(dbPath);
  mail.close();
  const chat = openChatGatewayDatabase(dbPath);
  chat.close();
  const hub = openWebhookHubDatabase(dbPath, { encryptKey: secrets.encryptKey });
  hub.close();
}

/**
 * Prepares the single shared SQLite database for all three modules and returns its path.
 * Module migrations run with isolated ledgers and table namespaces, and proxy settings converge
 * into the single Hub-owned setting.
 */
export function prepareDatabase(secrets: RuntimeSecrets): string {
  const dbPath = path.join(secrets.dataDir, UNIFIED_DATABASE_FILENAME);
  mkdirSync(secrets.dataDir, { recursive: true });
  ensureUnifiedMigrations(dbPath, secrets);

  const handle = openSqliteDatabase({ path: dbPath });
  try {
    handle.client.transaction(convergeProxySettings)(handle.client);
  } finally {
    handle.close();
  }
  return dbPath;
}
