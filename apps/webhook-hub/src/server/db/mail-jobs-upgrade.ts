import { encryptSecret } from '@mg/shared';
import type { Database } from 'bun:sqlite';
import { filterMailJobHeaders, mailJobPayloadAad } from '../mail-queue/store';
import mailJobsSql from './migrations/0006_mail_jobs.sql' with { type: 'text' };

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';
const MAIL_JOBS_TABLE = 'mail_jobs';
const UPGRADE_TABLE = 'mail_jobs__mg_upgrade';
const LEGACY_COLUMNS = ['payload_json', 'headers_json', 'raw_payload_enc'] as const;
const ENCRYPTED_COLUMNS = ['payload_enc', 'headers_enc'] as const;

type SqliteParam = string | number | null;

interface SqliteColumnInfo {
  name: string;
}

const MAIL_JOBS_STATEMENTS = mailJobsSql
  .split(STATEMENT_BREAKPOINT)
  .map((statement) => statement.trim())
  .filter((statement) => statement.length > 0);

const CREATE_TABLE_STATEMENT = MAIL_JOBS_STATEMENTS.find((statement) =>
  /^CREATE TABLE\b/i.test(statement),
);
const INDEX_STATEMENTS = MAIL_JOBS_STATEMENTS.filter((statement) =>
  /^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(statement),
);

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function readColumns(client: Database, table: string): SqliteColumnInfo[] {
  return client.query<SqliteColumnInfo, []>(`PRAGMA table_info(${quoteIdentifier(table)})`).all();
}

function upgradeTableSql(): string {
  if (!CREATE_TABLE_STATEMENT) {
    throw new Error('0006_mail_jobs migration is missing its CREATE TABLE statement');
  }
  return CREATE_TABLE_STATEMENT.replace(
    /^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?mail_jobs\b/i,
    `CREATE TABLE ${UPGRADE_TABLE}`,
  );
}

function needsUpgrade(columns: readonly SqliteColumnInfo[]): boolean {
  const names = new Set(columns.map((column) => column.name));
  const hasLegacy = LEGACY_COLUMNS.some((name) => names.has(name));
  const missingEncrypted = ENCRYPTED_COLUMNS.some((name) => !names.has(name));
  return hasLegacy || missingEncrypted;
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function parseLegacyHeaders(raw: string): Record<string, string> {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid mail_jobs.headers_json');
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value === 'string') headers[name] = value;
  }
  return headers;
}

function resolveEncryptedPayload(
  row: Record<string, unknown>,
  jobId: string,
  encryptKey: string | undefined,
): SqliteParam {
  const existing = row.payload_enc;
  if (hasText(existing)) return existing;
  const plaintext = row.payload_json;
  if (!hasText(plaintext) || !encryptKey) return null;
  return encryptSecret(plaintext, encryptKey, mailJobPayloadAad(jobId));
}

function resolveEncryptedHeaders(
  row: Record<string, unknown>,
  jobId: string,
  encryptKey: string | undefined,
): SqliteParam {
  const existing = row.headers_enc;
  if (hasText(existing)) return existing;
  const plaintext = row.headers_json;
  if (!hasText(plaintext) || !encryptKey) return null;
  // Legacy rows predate the header allowlist; re-encrypting through the same filter guarantees
  // credentials that slipped into old rows are not carried into the encrypted queue format.
  const filtered = filterMailJobHeaders(parseLegacyHeaders(plaintext));
  if (Object.keys(filtered).length === 0) return null;
  return encryptSecret(JSON.stringify(filtered), encryptKey, mailJobPayloadAad(jobId));
}

/**
 * Repairs historical `mail_jobs` shape drift that the migration ledger cannot see.
 *
 * Older Hub builds created `mail_jobs` with plaintext `payload_json`/`headers_json` columns and a
 * `raw_payload_enc` column while still recording 0006 in `__drizzle_migrations`, so the canonical
 * `payload_enc`/`headers_enc` schema never ran. The table is rebuilt inside one transaction:
 * in-flight plaintext payloads are sealed with the runtime encryption key (bound to the job id via
 * the same AAD the queue reads with). Completed jobs keep their delivery and callback metadata
 * only, consistent with the normal completion path.
 */
export function reconcileLegacyMailJobs(
  client: Database,
  options: { encryptKey?: string } = {},
): void {
  const columns = readColumns(client, MAIL_JOBS_TABLE);
  if (!needsUpgrade(columns)) return;
  const legacyNames = new Set(columns.map((column) => column.name));
  client
    .transaction(() => {
      if (columns.length === 0) {
        for (const statement of MAIL_JOBS_STATEMENTS) client.run(statement);
        return;
      }
      client.run(upgradeTableSql());
      const targetColumns = readColumns(client, UPGRADE_TABLE).map((column) => column.name);
      const insertColumns = targetColumns.filter(
        (name) => name === 'payload_enc' || name === 'headers_enc' || legacyNames.has(name),
      );
      const insertSql = `INSERT INTO ${UPGRADE_TABLE} (${insertColumns
        .map(quoteIdentifier)
        .join(', ')}) VALUES (${insertColumns.map(() => '?').join(', ')})`;
      const insert = client.query<unknown, SqliteParam[]>(insertSql);
      const rows = client.query<Record<string, SqliteParam>, []>('SELECT * FROM mail_jobs');
      for (const row of rows.iterate()) {
        const jobId = String(row.id);
        const done = row.status === 'done';
        if (
          !done &&
          !options.encryptKey &&
          (hasText(row.payload_json) || hasText(row.headers_json))
        ) {
          throw new Error('An encryption key is required to upgrade pending mail jobs');
        }
        const payloadEnc = done ? null : resolveEncryptedPayload(row, jobId, options.encryptKey);
        const headersEnc = done ? null : resolveEncryptedHeaders(row, jobId, options.encryptKey);
        const values = insertColumns.map((name) => {
          if (name === 'payload_enc') return payloadEnc;
          if (name === 'headers_enc') return headersEnc;
          return row[name] ?? null;
        });
        insert.run(...values);
      }
      client.run(`DROP TABLE ${MAIL_JOBS_TABLE}`);
      client.run(`ALTER TABLE ${UPGRADE_TABLE} RENAME TO ${MAIL_JOBS_TABLE}`);
      for (const statement of INDEX_STATEMENTS) client.run(statement);
    })
    .immediate();
}
