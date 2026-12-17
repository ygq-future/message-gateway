import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  GLOBAL_PROXY_SETTINGS_TABLE,
  normalizeHttpProxyUrl,
  openSqliteDatabase,
  writeGlobalProxyUrl,
  type RuntimeSecrets,
} from '@mg/shared';
import {
  MAIL_ACCOUNTS_TABLE,
  MAIL_COLLECTOR_SYSTEM_SETTINGS_TABLE,
  MAIL_PROXY_URL_SETTING_KEY,
  openMailCollectorDatabase,
} from '@mg/mail-collector';
import { openChatGatewayDatabase } from '@mg/chat-gateway';
import {
  WEBHOOK_HUB_AI_PROVIDERS_TABLE,
  WEBHOOK_HUB_REDACTION_RULES_TABLE,
  WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
  openWebhookHubDatabase,
} from '../../webhook-hub/src/server/db';
import {
  AI_MASTER_SWITCH_SETTING_KEY,
  AI_POLICY_SETTING_KEY,
} from '../../webhook-hub/src/server/ai/providers';
import {
  GUARD_SETTINGS_SETTING_KEY,
  OUTBOUND_PROXY_SETTING_KEY,
} from '../../webhook-hub/src/server/settings';

export const UNIFIED_DATABASE_FILENAME = 'message-gateway.db';
export const LEGACY_IMPORTS_TABLE = 'mg_legacy_imports';

const LEGACY_MAIL_DATABASE_FILENAME = 'mail-collector.db';
const LEGACY_HUB_DATABASE_FILENAME = 'webhook-hub.db';

/** Mail fields cleared on import so a fresh baseline is established without stale poll state. */
const MAIL_ACCOUNT_CLEARED_COLUMNS = [
  'last_polled_at',
  'last_poll_status',
  'last_error',
  'last_error_code',
] as const;

const HUB_WHITELIST_SETTING_KEYS = new Set<string>([
  AI_MASTER_SWITCH_SETTING_KEY,
  AI_POLICY_SETTING_KEY,
  GUARD_SETTINGS_SETTING_KEY,
  OUTBOUND_PROXY_SETTING_KEY,
]);

interface LegacyTableImportSpec {
  sourceTable: string;
  targetTable: string;
  where?: (row: Record<string, unknown>) => boolean;
  forcedNull?: readonly string[];
}

interface LegacyImportSource {
  filename: string;
  import(target: Database, legacy: Database): void;
}

const LEGACY_IMPORT_SOURCES: readonly LegacyImportSource[] = [
  {
    filename: LEGACY_MAIL_DATABASE_FILENAME,
    import(target, legacy) {
      importTable(legacy, target, {
        sourceTable: 'mail_accounts',
        targetTable: MAIL_ACCOUNTS_TABLE,
        forcedNull: MAIL_ACCOUNT_CLEARED_COLUMNS,
      });
      importTable(legacy, target, {
        sourceTable: 'system_settings',
        targetTable: MAIL_COLLECTOR_SYSTEM_SETTINGS_TABLE,
        where: (row) => row.key === MAIL_PROXY_URL_SETTING_KEY,
      });
    },
  },
  {
    filename: LEGACY_HUB_DATABASE_FILENAME,
    import(target, legacy) {
      importTable(legacy, target, {
        sourceTable: 'ai_providers',
        targetTable: WEBHOOK_HUB_AI_PROVIDERS_TABLE,
      });
      importTable(legacy, target, {
        sourceTable: 'redaction_rules',
        targetTable: WEBHOOK_HUB_REDACTION_RULES_TABLE,
      });
      importTable(legacy, target, {
        sourceTable: 'system_settings',
        targetTable: WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
        where: (row) => typeof row.key === 'string' && HUB_WHITELIST_SETTING_KEYS.has(row.key),
      });
    },
  },
];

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

function readColumns(client: Database, table: string): string[] {
  return client
    .query<{ name: string }, []>(`PRAGMA table_info(${quoteIdentifier(table)})`)
    .all()
    .map((column) => column.name);
}

function importTable(source: Database, target: Database, spec: LegacyTableImportSpec): void {
  if (!tableExists(source, spec.sourceTable)) return;
  if (!tableExists(target, spec.targetTable)) {
    throw new Error(`Unified database is missing target table "${spec.targetTable}"`);
  }

  const sourceColumns = readColumns(source, spec.sourceTable);
  const targetColumns = readColumns(target, spec.targetTable);
  const sourceColumnSet = new Set(sourceColumns);
  const forcedNull = new Set(spec.forcedNull ?? []);
  const insertColumns = targetColumns.filter(
    (column) => sourceColumnSet.has(column) || forcedNull.has(column),
  );

  const selectSql = `SELECT ${sourceColumns.map(quoteIdentifier).join(', ')} FROM ${quoteIdentifier(spec.sourceTable)}`;
  const rows = source.query<Record<string, unknown>, []>(selectSql).all();
  const selectedRows = spec.where ? rows.filter(spec.where) : rows;
  if (selectedRows.length === 0) return;
  if (insertColumns.length === 0) {
    throw new Error(
      `Cannot import "${spec.sourceTable}" into "${spec.targetTable}": no shared columns`,
    );
  }

  const insertSql = `INSERT INTO ${quoteIdentifier(spec.targetTable)} (${insertColumns
    .map(quoteIdentifier)
    .join(', ')}) VALUES (${insertColumns.map(() => '?').join(', ')})`;
  const statement = target.query<void, SQLQueryBindings[]>(insertSql);
  for (const row of selectedRows) {
    const values = insertColumns.map((column): SQLQueryBindings => {
      if (forcedNull.has(column)) return null;
      const value = row[column];
      return value === undefined || value === null ? null : (value as SQLQueryBindings);
    });
    statement.run(...values);
  }
}

function ensureLegacyImportsTable(client: Database): void {
  client.run(`
    CREATE TABLE IF NOT EXISTS ${quoteIdentifier(LEGACY_IMPORTS_TABLE)} (
      source TEXT PRIMARY KEY NOT NULL,
      imported_at TEXT NOT NULL
    )
  `);
}

function importLegacyDatabases(client: Database, dataDir: string): void {
  ensureLegacyImportsTable(client);
  const insertMarker = client.query<void, [string, string]>(
    `INSERT OR IGNORE INTO ${quoteIdentifier(LEGACY_IMPORTS_TABLE)} (source, imported_at) VALUES (?, ?)`,
  );
  const transaction = client.transaction(() => {
    const alreadyImported = new Set(
      client
        .query<{ source: string }, []>(
          `SELECT source FROM ${quoteIdentifier(LEGACY_IMPORTS_TABLE)}`,
        )
        .all()
        .map((row) => row.source),
    );
    for (const source of LEGACY_IMPORT_SOURCES) {
      if (alreadyImported.has(source.filename)) continue;
      const legacyPath = path.join(dataDir, source.filename);
      if (!existsSync(legacyPath)) continue;
      const legacy = new Database(legacyPath, { readonly: true });
      try {
        source.import(client, legacy);
      } finally {
        legacy.close();
      }
      insertMarker.run(source.filename, new Date().toISOString());
    }
  });
  transaction.immediate();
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
 * Module migrations run with isolated ledgers and table namespaces; on first use only the
 * whitelisted legacy configuration (mail accounts + IMAP proxy, AI/Guard settings and
 * redaction rules) is imported atomically. Legacy files are opened read-only and never deleted.
 * Safe to call repeatedly: completed imports are recorded and never re-applied.
 */
export function prepareDatabase(secrets: RuntimeSecrets): string {
  const dbPath = path.join(secrets.dataDir, UNIFIED_DATABASE_FILENAME);
  mkdirSync(secrets.dataDir, { recursive: true });
  ensureUnifiedMigrations(dbPath, secrets);

  const handle = openSqliteDatabase({ path: dbPath });
  try {
    importLegacyDatabases(handle.client, secrets.dataDir);
    handle.client.transaction(convergeProxySettings)(handle.client);
  } finally {
    handle.close();
  }
  return dbPath;
}
