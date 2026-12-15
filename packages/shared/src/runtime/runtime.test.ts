import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { Hono } from 'hono';
import {
  InvalidCredentialsError,
  LOCAL_SECRETS_FILENAME,
  MissingSecretsError,
  buildEmbeddedMigrations,
  createRequestLoggerMiddleware,
  createServiceLogger,
  hashPassword,
  isLocalMode,
  loadRuntimeSecrets,
  localConsolePeers,
  openSqliteDatabase,
  readSqlitePragmas,
  resolveDataDir,
  runSqliteMigrations,
} from '../index';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mg-shared-rt-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('@mg/shared runtime bootstrap & data directory resolver', () => {
  it('resolves data directory in priority order: --data-dir > MG_DATA_DIR > standalone sibling > cwd/data', () => {
    const cwd = path.resolve(os.tmpdir(), 'mg-cwd');
    const execPath = path.resolve(os.tmpdir(), 'mg-bin', 'message-gateway');

    expect(
      resolveDataDir({
        argv: ['--mode=all', '--data-dir', './custom-data'],
        env: { MG_DATA_DIR: './env-data' },
        cwd,
        execPath,
        isStandalone: true,
      }),
    ).toBe(path.resolve(cwd, './custom-data'));

    expect(
      resolveDataDir({
        argv: ['--data-dir=/var/lib/mg'],
        env: {},
        cwd,
        isStandalone: false,
      }),
    ).toBe(path.resolve(cwd, '/var/lib/mg'));

    expect(
      resolveDataDir({
        argv: [],
        env: { MG_DATA_DIR: './from-env' },
        cwd,
        execPath,
        isStandalone: true,
      }),
    ).toBe(path.resolve(cwd, './from-env'));

    expect(
      resolveDataDir({
        argv: [],
        env: {},
        cwd,
        execPath,
        isStandalone: true,
      }),
    ).toBe(path.join(path.dirname(execPath), 'data'));

    expect(
      resolveDataDir({
        argv: [],
        env: {},
        cwd,
        execPath,
        isStandalone: false,
      }),
    ).toBe(path.resolve(cwd, 'data'));

    expect(isLocalMode({ argv: ['--local'], env: {} })).toBe(true);
    expect(isLocalMode({ argv: [], env: { MG_LOCAL_MODE: 'true' } })).toBe(true);
    expect(isLocalMode({ argv: [], env: {} })).toBe(false);
  });

  it('builds local peer seeds on the console host/ports so an isolated loopback stack works', () => {
    const secrets = loadRuntimeSecrets({ localMode: true, dataDir: createTempDir(), env: {} });
    const peers = localConsolePeers(secrets, {
      MAIL_COLLECTOR_HOST: '127.0.0.2',
      WEBHOOK_HUB_ADMIN_HOST: '0.0.0.0',
      CHAT_GATEWAY_PORT: '4200',
    });

    expect(peers['mail-collector']?.url).toBe('http://127.0.0.2:3100');
    expect(peers['webhook-hub']?.url).toBe('http://127.0.0.1:3001');
    expect(peers['chat-gateway']?.url).toBe('http://127.0.0.1:4200');
    expect(peers['chat-gateway']?.adminUrl).toBe(peers['chat-gateway']?.url);
    expect(peers['mail-collector']?.ssoKey).toHaveLength(64);
  });

  it('fails fast in production mode listing every missing required environment variable', () => {
    let caught: unknown;
    try {
      loadRuntimeSecrets({
        localMode: false,
        env: {
          ADMIN_PASSWORD: 'prod-admin-pass-123',
          ENCRYPT_KEY: '   ',
        },
        dataDir: createTempDir(),
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(MissingSecretsError);
    if (!(caught instanceof MissingSecretsError)) return;
    expect(caught.missingVars).toEqual(['SESSION_SECRET', 'ENCRYPT_KEY', 'INTERNAL_API_TOKEN']);
    expect(caught.message).toContain('SESSION_SECRET');
    expect(caught.message).toContain('ENCRYPT_KEY');
    expect(caught.message).toContain('INTERNAL_API_TOKEN');
    expect(caught.message).not.toContain('ADMIN_PASSWORD,');
  });

  it('loads production secrets cleanly and supports both plaintext and scrypt-hashed ADMIN_PASSWORD', async () => {
    const hashedAdmin = await hashPassword('ProdHashedPass9!');
    const prodSecrets = loadRuntimeSecrets({
      localMode: false,
      env: {
        ADMIN_PASSWORD: hashedAdmin,
        SESSION_SECRET: 'prod-session-secret-0123456789abcdef',
        ENCRYPT_KEY: 'prod-encrypt-key-0123456789abcdef',
        INTERNAL_API_TOKEN: 'prod-internal-token-0123456789abcdef',
      },
      dataDir: createTempDir(),
    });

    expect(prodSecrets.mode).toBe('production');
    expect(prodSecrets.needsPasswordSetup).toBe(false);
    expect(prodSecrets.secretsFilePath).toBeNull();
    expect(await prodSecrets.verifyAdminPassword('ProdHashedPass9!')).toBe(true);
    expect(await prodSecrets.verifyAdminPassword('wrong')).toBe(false);
  });

  it('creates data/.secrets.json with unique random entropy in --local mode and persists first-run admin password', async () => {
    const dirA = createTempDir();
    const dirB = createTempDir();

    const secretsA = loadRuntimeSecrets({ argv: ['--local'], dataDir: dirA, env: {} });
    const secretsB = loadRuntimeSecrets({ argv: ['--local'], dataDir: dirB, env: {} });

    expect(secretsA.mode).toBe('local');
    expect(secretsA.needsPasswordSetup).toBe(true);
    expect(secretsA.secretsFilePath).toBe(path.join(dirA, LOCAL_SECRETS_FILENAME));
    expect(existsSync(path.join(dirA, LOCAL_SECRETS_FILENAME))).toBe(true);

    expect(secretsA.sessionSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(secretsA.encryptKey).toMatch(/^[0-9a-f]{64}$/);
    expect(secretsA.internalApiToken).toMatch(/^[0-9a-f]{64}$/);
    expect(secretsA.sessionSecret).not.toBe(secretsB.sessionSecret);
    expect(secretsA.encryptKey).not.toBe(secretsB.encryptKey);
    expect(secretsA.internalApiToken).not.toBe(secretsB.internalApiToken);

    await secretsA.setupAdminPassword?.('LocalFirstRun1!');
    expect(secretsA.needsPasswordSetup).toBe(false);
    expect(await secretsA.verifyAdminPassword('LocalFirstRun1!')).toBe(true);

    const diskContent = readFileSync(path.join(dirA, LOCAL_SECRETS_FILENAME), 'utf8');
    expect(diskContent).not.toContain('LocalFirstRun1!');
    expect(diskContent).toContain('scrypt$');

    const reloaded = loadRuntimeSecrets({ argv: ['--local'], dataDir: dirA, env: {} });
    expect(reloaded.needsPasswordSetup).toBe(false);
    expect(reloaded.sessionSecret).toBe(secretsA.sessionSecret);
    expect(reloaded.encryptKey).toBe(secretsA.encryptKey);
    expect(reloaded.internalApiToken).toBe(secretsA.internalApiToken);
    expect(await reloaded.verifyAdminPassword('LocalFirstRun1!')).toBe(true);
  });

  it('persists changeAdminPassword across reloads and rejects short local env overrides before writing disk', async () => {
    const dir = createTempDir();
    const secrets = loadRuntimeSecrets({ argv: ['--local'], dataDir: dir, env: {} });
    const sibling = loadRuntimeSecrets({ localMode: true, dataDir: dir, env: {} });
    const lock = `${secrets.secretsFilePath}.lock`;
    mkdirSync(lock);
    utimesSync(lock, 1, 1);
    if (!secrets.rotateInternalApiToken) throw new Error('Expected local token rotation');
    const rotated = secrets.rotateInternalApiToken();
    expect(sibling.internalApiToken).toBe(rotated);
    if (!secrets.setupAdminPassword || !secrets.changeAdminPassword) {
      throw new Error('Expected local mode password mutators');
    }
    await secrets.setupAdminPassword('InitialLocalPass1!');
    expect(sibling.needsPasswordSetup).toBe(false);
    expect(await sibling.verifyAdminPassword('InitialLocalPass1!')).toBe(true);

    let mismatchErr: unknown;
    try {
      await secrets.changeAdminPassword('WrongCurrent1!', 'RotatedLocalPass2!');
    } catch (err) {
      mismatchErr = err;
    }
    expect(mismatchErr).toBeInstanceOf(InvalidCredentialsError);

    await secrets.changeAdminPassword('InitialLocalPass1!', 'RotatedLocalPass2!');
    expect(await sibling.verifyAdminPassword('InitialLocalPass1!')).toBe(false);
    expect(await sibling.verifyAdminPassword('RotatedLocalPass2!')).toBe(true);

    const reloaded = loadRuntimeSecrets({ argv: ['--local'], dataDir: dir, env: {} });
    expect(await reloaded.verifyAdminPassword('InitialLocalPass1!')).toBe(false);
    expect(await reloaded.verifyAdminPassword('RotatedLocalPass2!')).toBe(true);

    const invalidDir = createTempDir();
    expect(() =>
      loadRuntimeSecrets({
        argv: ['--local'],
        dataDir: invalidDir,
        env: { SESSION_SECRET: 'too-short' },
      }),
    ).toThrow(/Invalid initial local secrets configuration/);
    expect(existsSync(path.join(invalidDir, LOCAL_SECRETS_FILENAME))).toBe(false);
  });
});

describe('@mg/shared bun:sqlite initializer & Drizzle migration runner', () => {
  const parentsTable = sqliteTable('parents', {
    id: integer('id').primaryKey(),
    name: text('name').notNull(),
  });

  const childrenTable = sqliteTable('children', {
    id: integer('id').primaryKey(),
    parentId: integer('parent_id')
      .notNull()
      .references(() => parentsTable.id),
    label: text('label').notNull(),
  });

  const journal = {
    version: '7',
    dialect: 'sqlite',
    entries: [
      {
        idx: 0,
        version: '6',
        when: 1_700_000_000_000,
        tag: '0000_create_parents',
        breakpoints: true,
      },
      {
        idx: 1,
        version: '6',
        when: 1_700_000_001_000,
        tag: '0001_create_children',
        breakpoints: true,
      },
    ],
  };

  const sql0 = `
    CREATE TABLE parents (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL
    );
    --> statement-breakpoint
    CREATE INDEX idx_parents_name ON parents (name);
  `;

  const sql1 = `
    CREATE TABLE children (
      id INTEGER PRIMARY KEY,
      parent_id INTEGER NOT NULL REFERENCES parents(id),
      label TEXT NOT NULL
    );
  `;

  it('verifies WAL, busy_timeout=5000, synchronous=NORMAL, and foreign_keys=ON on file-backed DBs', () => {
    const dir = createTempDir();
    const dbPath = path.join(dir, 'nested', 'service.db');
    const handle = openSqliteDatabase({
      path: dbPath,
      schema: { parents: parentsTable, children: childrenTable },
      migrations: {
        migrations: buildEmbeddedMigrations(journal, {
          '0000_create_parents': sql0,
          '0001_create_children': sql1,
        }),
      },
    });

    try {
      const livePragmas = readSqlitePragmas(handle.client);
      expect(livePragmas.journalMode).toBe('wal');
      expect(livePragmas.busyTimeout).toBe(5000);
      expect(livePragmas.synchronous).toBe(1);
      expect(livePragmas.foreignKeys).toBe(true);

      handle.db.insert(parentsTable).values({ id: 1, name: 'parent-1' }).run();
      handle.db.insert(childrenTable).values({ id: 10, parentId: 1, label: 'child-1' }).run();
      expect(handle.db.select().from(childrenTable).all()).toEqual([
        { id: 10, parentId: 1, label: 'child-1' },
      ]);

      expect(() => {
        handle.db.insert(childrenTable).values({ id: 11, parentId: 999, label: 'orphan' }).run();
      }).toThrow();
    } finally {
      handle.close();
    }
  });

  it('applies filesystem Drizzle migrations idempotently and shares ledger compatibility with embedded migrations', () => {
    const dir = createTempDir();
    const migrationsFolder = path.join(dir, 'drizzle');
    mkdirSync(path.join(migrationsFolder, 'meta'), { recursive: true });
    writeFileSync(
      path.join(migrationsFolder, 'meta', '_journal.json'),
      JSON.stringify(journal),
      'utf8',
    );
    writeFileSync(path.join(migrationsFolder, '0000_create_parents.sql'), sql0, 'utf8');
    writeFileSync(path.join(migrationsFolder, '0001_create_children.sql'), sql1, 'utf8');

    const handle = openSqliteDatabase({
      path: path.join(dir, 'folder-migrated.db'),
      schema: { parents: parentsTable, children: childrenTable },
    });

    try {
      const firstRun = runSqliteMigrations(handle, { migrationsFolder });
      expect(firstRun.appliedCount).toBe(2);
      expect(firstRun.totalCount).toBe(2);

      const secondRun = runSqliteMigrations(handle, { migrationsFolder });
      expect(secondRun.appliedCount).toBe(0);
      expect(secondRun.totalCount).toBe(2);

      const embeddedRun = runSqliteMigrations(handle, {
        migrations: buildEmbeddedMigrations(journal, {
          '0000_create_parents': sql0,
          '0001_create_children': sql1,
        }),
      });
      expect(embeddedRun.appliedCount).toBe(0);
      expect(embeddedRun.totalCount).toBe(2);
    } finally {
      handle.close();
    }
  });

  it('rolls back failed embedded migrations atomically without advancing the migration ledger', () => {
    const handle = openSqliteDatabase({ path: ':memory:' });
    try {
      expect(() =>
        runSqliteMigrations(handle, {
          migrations: [
            { tag: '0000_ok', when: 1000, sql: 'CREATE TABLE t1 (id INTEGER PRIMARY KEY);' },
            { tag: '0001_bad', when: 2000, sql: 'INVALID SQL STATEMENT;' },
          ],
        }),
      ).toThrow();

      const t1 = handle.client
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 't1'",
        )
        .get();
      expect(t1).toBeNull();
    } finally {
      handle.close();
    }
  });
});

describe('@mg/shared ServiceLogger & HTTP request logging middleware', () => {
  it('formats structured lines, enforces log levels, and redacts sensitive fields/tokens', () => {
    const lines: string[] = [];
    const logger = createServiceLogger({
      service: 'chat-gateway',
      level: 'info',
      now: () => Date.parse('2026-12-10T08:00:00.000Z'),
      write: (line) => lines.push(line),
    });

    logger.debug('binding', 'suppressed debug message');
    logger.info('binding:qq', 'Connecting with QQBot super-secret-tok', {
      sessionId: 'sess-1',
      appSecret: 'must-not-appear',
      accessToken: 'also-redacted',
      url: 'https://api.telegram.org/bot12345:RAW_TOKEN/getUpdates',
    });
    logger.warn('http', 'Auth failed with Bearer raw-bearer-token');

    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('2026-12-10T08:00:00.000Z INFO  [chat-gateway:binding:qq]');
    expect(lines[0]).toContain('QQBot <redacted>');
    expect(lines[0]).toContain('appSecret="<redacted>"');
    expect(lines[0]).toContain('accessToken="<redacted>"');
    expect(lines[0]).toContain('/bot<redacted>/getUpdates');
    expect(lines[0]).not.toContain('super-secret-tok');
    expect(lines[0]).not.toContain('must-not-appear');
    expect(lines[0]).not.toContain('RAW_TOKEN');
    expect(lines[1]).toContain('Bearer <redacted>');
    expect(lines[1]).not.toContain('raw-bearer-token');
  });

  it('logs every normal HTTP request at debug, samples probe noise, and keeps 4xx/5xx at warn/error', async () => {
    const events: Array<{ level: string; line: string }> = [];
    const logger = createServiceLogger({
      service: 'chat-gateway',
      level: 'debug',
      now: () => Date.parse('2026-12-10T08:00:00.000Z'),
      write: (line, level) => events.push({ level, line }),
      repeatWindowMs: 0,
    });

    const app = new Hono();
    let clock = 1000;
    app.use('*', createRequestLoggerMiddleware({ logger, now: () => clock }));
    app.get('/api/health', (c) => c.json({ ok: true }));
    app.get('/api/binding-sessions/:id', (c) => c.json({ ok: true, id: c.req.param('id') }));
    app.get('/api/providers', (c) => c.json({ ok: true }));
    app.post('/api/binding-sessions', (c) => c.json({ ok: true }, 201));
    app.get('/api/fail', (c) => c.json({ ok: false }, 401));
    app.get('/api/boom', (c) => c.json({ ok: false }, 500));

    await app.request('/api/health');
    await app.request('/api/health');
    await app.request('/api/binding-sessions/abc-123');
    await app.request('/api/providers');
    await app.request('/api/providers');
    await app.request('/api/binding-sessions', { method: 'POST' });
    await app.request('/api/fail');
    await app.request('/api/boom');

    expect(events.map((e) => e.level)).toEqual([
      'debug',
      'debug',
      'debug',
      'debug',
      'warn',
      'error',
    ]);
    expect(events[0]?.line).toContain('GET /api/health status=200');
    expect(events[1]?.line).toContain('GET /api/binding-sessions/abc-123 status=200');
    expect(events[2]?.line).toContain('GET /api/providers status=200');
    expect(events[3]?.line).toContain('POST /api/binding-sessions status=201');
    expect(events[4]?.line).toContain('GET /api/fail status=401');
    expect(events[5]?.line).toContain('GET /api/boom status=500');

    clock += 60_000;
    await app.request('/api/health');
    expect(events).toHaveLength(7);
    expect(events[6]?.line).toContain('suppressed=1');
    await app.request('/favicon.ico');
    await app.request('/.well-known/appspecific/com.chrome.devtools.json');
    await app.request('/api/unknown');
    expect(events.slice(7).map((event) => event.level)).toEqual(['debug', 'debug', 'warn']);
  });
});
