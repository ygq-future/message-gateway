import { DEFAULT_MIGRATIONS_TABLE, DEFAULT_SQLITE_BUSY_TIMEOUT_MS } from '../defaults';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { drizzle, type BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { migrate as drizzleMigrate } from 'drizzle-orm/bun-sqlite/migrator';

const STATEMENT_BREAKPOINT = '--> statement-breakpoint';
const SAFE_SQL_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface SqlitePragmaState {
  journalMode: string;
  busyTimeout: number;
  synchronous: number;
  foreignKeys: boolean;
}

export interface EmbeddedSqliteMigration {
  /** Drizzle journal tag or unique migration name (e.g. `'0000_init'`). */
  tag: string;
  /** Monotonic creation timestamp in milliseconds (matches Drizzle `_journal.json` `when`). */
  when: number;
  /** Raw SQL migration text (supports Drizzle `--> statement-breakpoint` delimiters). */
  sql: string;
}

export interface DrizzleJournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

export interface DrizzleJournal {
  version: string;
  dialect: string;
  entries: readonly DrizzleJournalEntry[];
}

export type SqliteMigrationSource =
  | {
      /** Path to a Drizzle-generated migrations directory containing `meta/_journal.json` and `.sql` files. */
      migrationsFolder: string;
      migrationsTable?: string;
    }
  | {
      /** Pre-loaded or embedded migrations for standalone executables and in-memory tests. */
      migrations: readonly EmbeddedSqliteMigration[];
      migrationsTable?: string;
    };

export interface MigrationRunResult {
  appliedCount: number;
  totalCount: number;
  migrationsTable: string;
}

export interface OpenSqliteOptions<TSchema extends Record<string, unknown>> {
  /** File path or `':memory:'`. Parent directories are created automatically for file-backed DBs. */
  path: string;
  /** Optional Drizzle table schema map. */
  schema?: TSchema;
  /** Override `PRAGMA busy_timeout` in ms. Defaults to `5000`. */
  busyTimeoutMs?: number;
  /** Optional migration source to apply immediately after enforcing PRAGMAs. */
  migrations?: SqliteMigrationSource;
}

export interface SqliteDatabaseHandle<
  TSchema extends Record<string, unknown> = Record<string, never>,
> {
  readonly path: string;
  readonly client: Database;
  readonly db: BunSQLiteDatabase<TSchema> & { $client: Database };
  readonly pragmas: SqlitePragmaState;
  close(): void;
}

function assertSafeIdentifier(name: string): string {
  if (!SAFE_SQL_IDENTIFIER_RE.test(name)) {
    throw new Error(`Invalid SQLite table identifier: "${name}"`);
  }
  return name;
}

/**
 * Reads the active `journal_mode`, `busy_timeout`, `synchronous`, and `foreign_keys` PRAGMA values.
 */
export function readSqlitePragmas(client: Database): SqlitePragmaState {
  const journalRow = client.query<{ journal_mode: string }, []>('PRAGMA journal_mode').get();
  const timeoutRow = client.query<{ timeout: number }, []>('PRAGMA busy_timeout').get();
  const syncRow = client.query<{ synchronous: number }, []>('PRAGMA synchronous').get();
  const fkRow = client.query<{ foreign_keys: number }, []>('PRAGMA foreign_keys').get();

  return {
    journalMode: String(journalRow?.journal_mode ?? '').toLowerCase(),
    busyTimeout: Number(timeoutRow?.timeout ?? 0),
    synchronous: Number(syncRow?.synchronous ?? 0),
    foreignKeys: Number(fkRow?.foreign_keys ?? 0) === 1,
  };
}

/**
 * Builds `EmbeddedSqliteMigration[]` from a Drizzle `meta/_journal.json` object and a `tag -> sql` map,
 * enabling static SQL imports in `bun build --compile` single-file binaries.
 */
export function buildEmbeddedMigrations(
  journal: DrizzleJournal,
  sqlByTag: Record<string, string>,
): EmbeddedSqliteMigration[] {
  return journal.entries.map((entry) => {
    const sql = sqlByTag[entry.tag];
    if (sql === undefined) {
      throw new Error(`Missing embedded migration SQL for journal tag "${entry.tag}"`);
    }
    return {
      tag: entry.tag,
      when: entry.when,
      sql,
    };
  });
}

function countRecordedMigrations(client: Database, table: string): number {
  const exists = client
    .query<{ name: string }, [string]>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .get(table);
  if (!exists) return 0;
  const row = client.query<{ count: number }, []>(`SELECT COUNT(*) AS count FROM "${table}"`).get();
  return Number(row?.count ?? 0);
}

function runEmbeddedMigrations(
  client: Database,
  migrations: readonly EmbeddedSqliteMigration[],
  migrationsTable: string,
): MigrationRunResult {
  const table = assertSafeIdentifier(migrationsTable);
  client.run(`
    CREATE TABLE IF NOT EXISTS "${table}" (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at numeric
    )
  `);

  const lastRow = client
    .query<{ created_at: number }, []>(
      `SELECT created_at FROM "${table}" ORDER BY created_at DESC LIMIT 1`,
    )
    .get();
  const lastCreatedAt = lastRow ? Number(lastRow.created_at) : undefined;

  const ordered = [...migrations].sort((a, b) => a.when - b.when);
  const insertStmt = client.query<void, [string, number]>(
    `INSERT INTO "${table}" ("hash", "created_at") VALUES (?, ?)`,
  );

  let appliedCount = 0;
  client.run('BEGIN');
  try {
    for (const migration of ordered) {
      if (lastCreatedAt !== undefined && lastCreatedAt >= migration.when) {
        continue;
      }
      const chunks = migration.sql
        .split(STATEMENT_BREAKPOINT)
        .map((chunk) => chunk.trim())
        .filter((chunk) => chunk.length > 0);
      for (const stmt of chunks) {
        client.run(stmt);
      }
      const hash = createHash('sha256').update(migration.sql).digest('hex');
      insertStmt.run(hash, migration.when);
      appliedCount += 1;
    }
    client.run('COMMIT');
  } catch (err) {
    if (client.inTransaction) {
      try {
        client.run('ROLLBACK');
      } catch {
        // Preserve the original migration failure if SQLite already aborted the transaction.
      }
    }
    throw err;
  } finally {
    insertStmt.finalize();
  }

  return {
    appliedCount,
    totalCount: countRecordedMigrations(client, table),
    migrationsTable: table,
  };
}

/**
 * Applies Drizzle SQLite migrations idempotently from either a filesystem folder
 * (`meta/_journal.json` + `.sql`) or embedded standalone-binary migration definitions.
 * Both modes share the exact same `__drizzle_migrations` ledger schema and semantics.
 */
export function runSqliteMigrations<TSchema extends Record<string, unknown>>(
  handle: Pick<SqliteDatabaseHandle<TSchema>, 'client' | 'db'>,
  source: SqliteMigrationSource,
): MigrationRunResult {
  const table = assertSafeIdentifier(source.migrationsTable ?? DEFAULT_MIGRATIONS_TABLE);

  if ('migrations' in source) {
    return runEmbeddedMigrations(handle.client, source.migrations, table);
  }

  const before = countRecordedMigrations(handle.client, table);
  drizzleMigrate(handle.db, {
    migrationsFolder: source.migrationsFolder,
    migrationsTable: table,
  });
  const after = countRecordedMigrations(handle.client, table);

  return {
    appliedCount: Math.max(0, after - before),
    totalCount: after,
    migrationsTable: table,
  };
}

/**
 * Opens a `bun:sqlite` database, enforces `WAL`, `busy_timeout=5000`, `synchronous=NORMAL`,
 * and `foreign_keys=ON`, verifies the active PRAGMAs, wraps with Drizzle ORM, and optionally
 * applies migrations.
 */
export function openSqliteDatabase<TSchema extends Record<string, unknown> = Record<string, never>>(
  options: OpenSqliteOptions<TSchema>,
): SqliteDatabaseHandle<TSchema> {
  const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_SQLITE_BUSY_TIMEOUT_MS;
  if (!Number.isInteger(busyTimeoutMs) || busyTimeoutMs < 0) {
    throw new Error('SQLite busyTimeoutMs must be a non-negative integer');
  }

  const isMemory = options.path === ':memory:';
  if (!isMemory) {
    mkdirSync(path.dirname(path.resolve(options.path)), { recursive: true });
  }

  const client = new Database(options.path, { create: true });
  try {
    client.run('PRAGMA journal_mode = WAL;');
    client.run(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
    client.run('PRAGMA synchronous = NORMAL;');
    client.run('PRAGMA foreign_keys = ON;');
    client.run('PRAGMA secure_delete = ON;');

    const pragmas = readSqlitePragmas(client);
    if (!isMemory && pragmas.journalMode !== 'wal') {
      throw new Error(
        `Failed to enable SQLite WAL journal_mode for "${options.path}" (got "${pragmas.journalMode}")`,
      );
    }
    if (pragmas.busyTimeout !== busyTimeoutMs) {
      throw new Error(
        `Failed to set SQLite busy_timeout=${busyTimeoutMs} (got ${pragmas.busyTimeout})`,
      );
    }
    if (!pragmas.foreignKeys) {
      throw new Error('Failed to enable SQLite foreign_keys PRAGMA');
    }

    const db = options.schema ? drizzle(client, { schema: options.schema }) : drizzle(client);
    const handle: SqliteDatabaseHandle<TSchema> = {
      path: options.path,
      client,
      db: db as BunSQLiteDatabase<TSchema> & { $client: Database },
      pragmas,
      close() {
        client.close(false);
        // Drizzle bun-sqlite prepares statements without calling finalize(), leaving
        // sqlite3_close_v2 deferred until GC. Flush unreachable statements on Windows
        // so WAL/DB file handles are released synchronously on shutdown.
        if (process.platform === 'win32') {
          Bun.gc(true);
        }
      },
    };

    if (options.migrations) {
      runSqliteMigrations(handle, options.migrations);
    }

    return handle;
  } catch (err) {
    client.close(false);
    if (process.platform === 'win32') {
      Bun.gc(true);
    }
    throw err;
  }
}

/**
 * Wraps an already-open SQLite connection with a module-specific Drizzle schema view.
 * The returned handle borrows `client` and leaves connection closing to the owner.
 */
export function createSqliteSchemaView<TSchema extends Record<string, unknown>>(
  owner: Pick<SqliteDatabaseHandle<Record<string, unknown>>, 'path' | 'client' | 'pragmas'>,
  schema: TSchema,
): SqliteDatabaseHandle<TSchema> {
  return {
    path: owner.path,
    client: owner.client,
    db: drizzle(owner.client, { schema }),
    pragmas: owner.pragmas,
    close() {
      // Borrowed view: the owner closes the shared SQLite connection.
    },
  };
}
