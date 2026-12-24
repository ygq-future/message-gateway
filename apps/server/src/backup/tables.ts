import type { Database, SQLQueryBindings } from 'bun:sqlite';
import {
  GLOBAL_PROXY_AAD,
  GLOBAL_PROXY_SETTING_KEY,
  decryptSecret,
  decryptStoredProxyUrl,
  encryptSecret,
  encryptStoredProxyUrl,
} from '@mg/shared';
import { z } from 'zod';
import { AI_FAILURE_RETENTION_SETTING_KEY, failureAad } from '../audit/ai-failures';
import { auditRawPayloadAad } from '../audit/store';
import { providerAad, providerProxyAad } from '../ai/providers';
import { AUTH_MFA_SETTING_KEY, MFA_SECRET_AAD } from '../auth-security';
import { SETTING_KEYS as CHAT_SETTING_KEYS } from '../chat/db';
import { providerAccountProxyAad, providerAccountSecretAad } from '../chat/providers/types';
import { WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE } from '../db/schema';
import { mailAccountProxyAad } from '../mail/accounts';
import { mailAccountSecretAad } from '../mail/imap/probe';
import { PUSH_LOCALE_SETTING_KEY } from '../routing/locale';
import {
  GUARD_SETTINGS_SETTING_KEY,
  MESSAGE_RETENTION_SETTING_KEY,
  SYSTEM_ONE_API_KEY_AAD,
  SYSTEM_ONE_PROXY_AAD,
  SYSTEM_ONE_SETTING_KEY,
} from '../settings';
import { sourceSecretAad } from '../sources/repository';
import { BackupError } from './envelope';

type SqlRow = Record<string, SQLQueryBindings>;

export const ROUTING_SETTING_KEYS = [PUSH_LOCALE_SETTING_KEY] as const;
export const AI_SETTING_KEYS = [
  'ai.master.enabled',
  'ai.policy',
  SYSTEM_ONE_SETTING_KEY,
  AI_FAILURE_RETENTION_SETTING_KEY,
] as const;
export const HUB_SYSTEM_SETTING_KEYS = [
  GLOBAL_PROXY_SETTING_KEY,
  MESSAGE_RETENTION_SETTING_KEY,
  GUARD_SETTINGS_SETTING_KEY,
  'internalMail.bodyDedup',
] as const;
export const CHAT_SYSTEM_SETTING_KEYS = [
  CHAT_SETTING_KEYS.qqDailyQuotaLimit,
  CHAT_SETTING_KEYS.qqDailyQuotaWarningThreshold,
  CHAT_SETTING_KEYS.httpTimeoutMs,
] as const;

function rowId(row: SqlRow): string {
  return typeof row.id === 'string' ? row.id : '';
}

interface TableColumnSpec {
  table: string;
  orderBy?: string;
  encryptedFields?: ReadonlyArray<{
    column: string;
    aad: (id: string) => string;
    kind: 'secret' | 'proxy';
  }>;
  uniqueKeys?: ReadonlyArray<readonly string[]>;
}

const TABLE_SPECS: Record<string, TableColumnSpec> = {
  sources: {
    table: 'sources',
    orderBy: 'key ASC',
    encryptedFields: [{ column: 'secret_enc', aad: sourceSecretAad, kind: 'secret' }],
    uniqueKeys: [['key']],
  },
  source_notification_states: {
    table: 'source_notification_states',
    orderBy: 'source_ref ASC',
  },
  mail_accounts: {
    table: 'mail_accounts',
    orderBy: 'created_at ASC, id ASC',
    encryptedFields: [
      { column: 'secret_enc', aad: mailAccountSecretAad, kind: 'secret' },
      { column: 'proxy_url', aad: mailAccountProxyAad, kind: 'proxy' },
    ],
  },
  provider_accounts: {
    table: 'provider_accounts',
    orderBy: 'created_at ASC, id ASC',
    encryptedFields: [
      { column: 'secret_enc', aad: providerAccountSecretAad, kind: 'secret' },
      { column: 'proxy_url', aad: providerAccountProxyAad, kind: 'proxy' },
    ],
  },
  channel_aliases: {
    table: 'channel_aliases',
    orderBy: 'alias ASC',
    uniqueKeys: [['alias']],
  },
  channel_bindings: {
    table: 'channel_bindings',
    orderBy: 'created_at ASC, id ASC',
    uniqueKeys: [['channel_alias_id', 'provider_account_id', 'target_type', 'target_id']],
  },
  routing_rules: {
    table: 'routing_rules',
    orderBy: 'priority ASC, id ASC',
  },
  redaction_rules: {
    table: 'redaction_rules',
    orderBy: 'sort_order ASC, key ASC',
    uniqueKeys: [['key']],
  },
  ai_providers: {
    table: 'ai_providers',
    orderBy: 'priority ASC, id ASC',
    encryptedFields: [
      { column: 'api_key_enc', aad: providerAad, kind: 'secret' },
      { column: 'proxy_url', aad: providerProxyAad, kind: 'proxy' },
    ],
  },
  event_audits: {
    table: 'event_audits',
    orderBy: 'created_at ASC, id ASC',
    encryptedFields: [{ column: 'raw_payload_enc', aad: auditRawPayloadAad, kind: 'secret' }],
  },
  delivery_jobs: {
    table: 'delivery_jobs',
    orderBy: 'created_at ASC, id ASC',
    uniqueKeys: [['dispatch_id', 'binding_id']],
  },
  push_outbox: {
    table: 'push_outbox',
    orderBy: 'created_at ASC, id ASC',
    uniqueKeys: [['idempotency_key']],
  },
  poll_logs: {
    table: 'poll_logs',
    orderBy: 'started_at ASC, id ASC',
  },
  mailbox_cursors: {
    table: 'mailbox_cursors',
    orderBy: 'account_id ASC, folder ASC',
    uniqueKeys: [['account_id', 'folder']],
  },
  quota_counters: {
    table: 'quota_counters',
    orderBy: 'quota_date ASC, id ASC',
    uniqueKeys: [['provider_account_id', 'target_type', 'target_id', 'quota_date']],
  },
  ai_failures: {
    table: 'ai_failures',
    orderBy: 'created_at ASC, id ASC',
    encryptedFields: [
      { column: 'prompt_enc', aad: failureAad, kind: 'secret' },
      { column: 'response_enc', aad: failureAad, kind: 'secret' },
    ],
  },
};

export interface ExportedSettingRow {
  key: string;
  value: unknown;
  updatedAt: string;
}

const tableRowsSchema = z.array(z.record(z.string(), z.unknown()));
const settingRowSchema = z.object({
  key: z.string().min(1),
  value: z.unknown(),
  updatedAt: z.string().optional(),
});

export function countTableRows(client: Database, table: string): number {
  const row = client.query(`SELECT COUNT(*) AS count FROM "${table}"`).get() as {
    count: number;
  } | null;
  return row?.count ?? 0;
}

export function countSettingKeys(client: Database, table: string, keys: readonly string[]): number {
  if (keys.length === 0) return 0;
  const placeholders = keys.map(() => '?').join(', ');
  const row = client
    .query(`SELECT COUNT(*) AS count FROM "${table}" WHERE key IN (${placeholders})`)
    .get(...keys) as { count: number } | null;
  return row?.count ?? 0;
}

export function parseTableArray(value: unknown, label: string): Array<Record<string, unknown>> {
  if (value === undefined) return [];
  const parsed = tableRowsSchema.safeParse(value);
  if (!parsed.success) {
    throw new BackupError('invalid_backup', `Invalid table rows for ${label}`, 400);
  }
  return parsed.data;
}

export function parseSettingArray(value: unknown, label: string): ExportedSettingRow[] {
  if (value === undefined) return [];
  const parsed = z.array(settingRowSchema).safeParse(value);
  if (!parsed.success) {
    throw new BackupError('invalid_backup', `Invalid settings payload for ${label}`, 400);
  }
  return parsed.data.map((item) => ({
    key: item.key,
    value: item.value,
    updatedAt: item.updatedAt ?? new Date().toISOString(),
  }));
}

interface SettingCodec {
  exportValue: (value: unknown, encryptKey: string) => unknown;
  importValue: (value: unknown, encryptKey: string) => unknown;
}

const HUB_SETTING_CODECS: Readonly<Record<string, SettingCodec>> = {
  [GLOBAL_PROXY_SETTING_KEY]: {
    exportValue: (value, encryptKey) =>
      typeof value === 'string' && value.length > 0
        ? decryptStoredProxyUrl(value, encryptKey, GLOBAL_PROXY_AAD)
        : value,
    importValue: (value, encryptKey) =>
      typeof value === 'string' && value.trim().length > 0
        ? encryptStoredProxyUrl(value.trim(), encryptKey, GLOBAL_PROXY_AAD)
        : value,
  },
  [SYSTEM_ONE_SETTING_KEY]: {
    exportValue: (value, encryptKey) => {
      if (typeof value !== 'object' || value === null) return value;
      const record = { ...(value as Record<string, unknown>) };
      if (typeof record.apiKeyEnc === 'string' && record.apiKeyEnc.length > 0) {
        record.apiKey = decryptSecret(record.apiKeyEnc, encryptKey, SYSTEM_ONE_API_KEY_AAD);
      }
      delete record.apiKeyEnc;
      if (typeof record.proxyUrl === 'string' && record.proxyUrl.length > 0) {
        record.proxyUrl = decryptStoredProxyUrl(record.proxyUrl, encryptKey, SYSTEM_ONE_PROXY_AAD);
      }
      return record;
    },
    importValue: (value, encryptKey) => {
      if (typeof value !== 'object' || value === null) return value;
      const record = { ...(value as Record<string, unknown>) };
      if (typeof record.apiKey === 'string' && record.apiKey.length > 0) {
        record.apiKeyEnc = encryptSecret(record.apiKey, encryptKey, SYSTEM_ONE_API_KEY_AAD);
      } else {
        record.apiKeyEnc = null;
      }
      delete record.apiKey;
      if (typeof record.proxyUrl === 'string' && record.proxyUrl.trim().length > 0) {
        record.proxyUrl = encryptStoredProxyUrl(
          record.proxyUrl.trim(),
          encryptKey,
          SYSTEM_ONE_PROXY_AAD,
        );
      }
      return record;
    },
  },
  [AUTH_MFA_SETTING_KEY]: {
    exportValue: (value, encryptKey) => {
      if (typeof value !== 'object' || value === null) return value;
      const record = { ...(value as Record<string, unknown>) };
      if (typeof record.secretEnc === 'string' && record.secretEnc.length > 0) {
        record.secret = decryptSecret(record.secretEnc, encryptKey, MFA_SECRET_AAD);
      }
      delete record.secretEnc;
      delete record.pendingSecretEnc;
      delete record.pendingExpiresAtMs;
      return record;
    },
    importValue: (value, encryptKey) => {
      if (typeof value !== 'object' || value === null) return value;
      const record = { ...(value as Record<string, unknown>) };
      if (typeof record.secret === 'string' && record.secret.length > 0) {
        record.secretEnc = encryptSecret(record.secret, encryptKey, MFA_SECRET_AAD);
      } else {
        record.secretEnc = null;
      }
      delete record.secret;
      record.pendingSecretEnc = null;
      record.pendingExpiresAtMs = null;
      return record;
    },
  },
};

export function readSettingRows(
  client: Database,
  table: string,
  keys: readonly string[],
  encryptKey: string,
): ExportedSettingRow[] {
  if (keys.length === 0) return [];
  const placeholders = keys.map(() => '?').join(', ');
  const rows = client
    .query(
      `SELECT key, value_json, updated_at FROM "${table}" WHERE key IN (${placeholders}) ORDER BY key ASC`,
    )
    .all(...keys) as Array<{ key: string; value_json: string; updated_at: string }>;

  const result: ExportedSettingRow[] = [];
  for (const row of rows) {
    let value: unknown;
    try {
      value = JSON.parse(row.value_json);
    } catch {
      continue;
    }
    if (table === WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE) {
      const codec = HUB_SETTING_CODECS[row.key];
      if (codec) value = codec.exportValue(value, encryptKey);
    }
    result.push({ key: row.key, value, updatedAt: row.updated_at });
  }
  return result;
}

export function writeSettingRow(
  client: Database,
  table: string,
  row: ExportedSettingRow,
  encryptKey: string,
  nowIso: string,
): void {
  let value = row.value;
  if (table === WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE) {
    const codec = HUB_SETTING_CODECS[row.key];
    if (codec) value = codec.importValue(value, encryptKey);
  }
  client
    .query(
      `INSERT INTO "${table}" (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    )
    .run(row.key, JSON.stringify(value), row.updatedAt || nowIso);
}

export function deleteSettingKeys(client: Database, table: string, keys: readonly string[]): void {
  if (keys.length === 0) return;
  const placeholders = keys.map(() => '?').join(', ');
  client.query(`DELETE FROM "${table}" WHERE key IN (${placeholders})`).run(...keys);
}

export function exportTableRows(
  client: Database,
  specKey: string,
  encryptKey: string,
): Array<Record<string, unknown>> {
  const spec = TABLE_SPECS[specKey];
  if (!spec) return [];
  const orderClause = spec.orderBy ? ` ORDER BY ${spec.orderBy}` : '';
  const rows = client.query(`SELECT * FROM "${spec.table}"${orderClause}`).all() as SqlRow[];
  if (!spec.encryptedFields || spec.encryptedFields.length === 0) {
    return rows;
  }
  return rows.map((raw) => {
    const out: Record<string, unknown> = { ...raw };
    for (const field of spec.encryptedFields ?? []) {
      const val = out[field.column];
      if (typeof val !== 'string' || val.length === 0) continue;
      out[field.column] =
        field.kind === 'proxy'
          ? decryptStoredProxyUrl(val, encryptKey, field.aad(rowId(raw)))
          : decryptSecret(val, encryptKey, field.aad(rowId(raw)));
    }
    return out;
  });
}

export function insertTableRows(
  client: Database,
  specKey: string,
  rows: ReadonlyArray<Record<string, unknown>>,
  encryptKey: string,
): number {
  const spec = TABLE_SPECS[specKey];
  if (!spec || rows.length === 0) return 0;
  const columnRows = client.query(`PRAGMA table_info("${spec.table}")`).all() as Array<{
    name: string;
  }>;
  const validColumns = new Set(columnRows.map((row) => row.name));
  let inserted = 0;

  for (const raw of rows) {
    const row: Record<string, unknown> = { ...raw };
    for (const field of spec.encryptedFields ?? []) {
      const val = row[field.column];
      if (typeof val !== 'string' || val.length === 0) continue;
      row[field.column] =
        field.kind === 'proxy'
          ? encryptStoredProxyUrl(val, encryptKey, field.aad(rowId(row as SqlRow)))
          : encryptSecret(val, encryptKey, field.aad(rowId(row as SqlRow)));
    }

    const columns = Object.keys(row).filter((col) => validColumns.has(col));
    if (columns.length === 0) continue;

    for (const uniqueCols of spec.uniqueKeys ?? []) {
      const hasAll = uniqueCols.every((col) => row[col] !== undefined && row[col] !== null);
      if (!hasAll) continue;
      const whereClause = uniqueCols.map((col) => `"${col}" = ?`).join(' AND ');
      const values = uniqueCols.map((col) => row[col] as SQLQueryBindings);
      if (row.id !== undefined && validColumns.has('id')) {
        client
          .query(`DELETE FROM "${spec.table}" WHERE ${whereClause} AND "id" != ?`)
          .run(...values, row.id as SQLQueryBindings);
      }
    }

    const quotedCols = columns.map((col) => `"${col}"`).join(', ');
    const placeholders = columns.map(() => '?').join(', ');
    const values = columns.map(
      (col) => (row[col] === undefined ? null : row[col]) as SQLQueryBindings,
    );
    client
      .query(`INSERT OR REPLACE INTO "${spec.table}" (${quotedCols}) VALUES (${placeholders})`)
      .run(...values);
    inserted += 1;
  }

  return inserted;
}
