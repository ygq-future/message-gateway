import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'bun:test';
import { canonicalEventSchema, openSqliteDatabase, type CanonicalEvent } from '@mg/shared';
import { eq } from 'drizzle-orm';
import {
  openWebhookHubDatabase,
  WEBHOOK_HUB_MIGRATIONS,
  WEBHOOK_HUB_MIGRATIONS_TABLE,
  type WebhookHubDbHandle,
} from '../index';
import { mailJobs } from '../mail-jobs-schema';
import { enqueueMailJob, readMailJobHeaders, readMailJobPayload } from '../../mail-queue/store';

const ENCRYPT_KEY = 'k'.repeat(64);
const NOW_MS = Date.parse('2026-12-15T02:00:00.000Z');
const tempDatabases: string[] = [];

const LEGACY_MAIL_JOBS_DDL = `CREATE TABLE mail_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  source_key TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  payload_json TEXT NOT NULL,
  received_at TEXT NOT NULL,
  content_type TEXT,
  headers_json TEXT NOT NULL DEFAULT '{}',
  raw_payload_enc TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  audit_id TEXT,
  hub_status TEXT,
  hub_status_reason TEXT,
  routes_json TEXT NOT NULL DEFAULT '[]',
  callback_status TEXT NOT NULL DEFAULT 'pending',
  callback_attempt_count INTEGER NOT NULL DEFAULT 0,
  callback_next_attempt_at INTEGER,
  callback_last_error TEXT,
  callback_completed_at INTEGER
)`;

interface LegacyRow {
  id: string;
  event: CanonicalEvent;
  headers: Record<string, string>;
  rawPayloadEnc: string | null;
  status?: string;
}

function makeEvent(overrides: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-legacy-1',
    idempotencyKey: 'mail:idem-legacy-1',
    sourceType: 'email',
    sourceKey: 'mail-collector',
    occurredAt: '2026-12-15T01:59:00.000Z',
    receivedAt: '2026-12-15T02:00:00.000Z',
    sender: { address: 'sender@example.com', name: 'Alerts' },
    title: 'Legacy login code',
    content: 'Your verification code is 654321',
    tags: [],
    metadata: {},
    ...overrides,
  });
}

function createTempDbPath(): string {
  const file = path.join(os.tmpdir(), `mg-hub-mail-jobs-${crypto.randomUUID()}.db`);
  tempDatabases.push(file);
  return file;
}

/**
 * Builds a database whose migration ledger already records 0000-0008 while `mail_jobs` keeps the
 * historical plaintext shape, matching the drifted production database.
 */
function createDriftedDb(rows: LegacyRow[]): string {
  const dbPath = createTempDbPath();
  const legacy = openSqliteDatabase({
    path: dbPath,
    migrations: {
      migrations: WEBHOOK_HUB_MIGRATIONS.slice(0, 9),
      migrationsTable: WEBHOOK_HUB_MIGRATIONS_TABLE,
    },
  });
  try {
    legacy.client.run('DROP TABLE mail_jobs');
    legacy.client.run(LEGACY_MAIL_JOBS_DDL);
    legacy.client.run(
      'CREATE UNIQUE INDEX uq_mail_jobs_event_attempt ON mail_jobs (event_id, attempt)',
    );
    legacy.client.run('CREATE INDEX idx_mail_jobs_claim ON mail_jobs (status, next_attempt_at)');
    legacy.client.run(
      'CREATE INDEX idx_mail_jobs_callback ON mail_jobs (callback_status, callback_next_attempt_at)',
    );
    legacy.client.run('CREATE INDEX idx_mail_jobs_event ON mail_jobs (event_id, created_at)');
    const insert = legacy.client.query(
      `INSERT INTO mail_jobs (
        id, event_id, idempotency_key, source_key, attempt, status, payload_json, received_at,
        content_type, headers_json, raw_payload_enc, created_at, updated_at, next_attempt_at
      ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'application/json', ?, ?, ?, ?, ?)`,
    );
    for (const row of rows) {
      insert.run(
        row.id,
        row.event.eventId,
        row.event.idempotencyKey,
        row.event.sourceKey,
        row.status ?? 'queued',
        JSON.stringify(row.event),
        row.event.receivedAt,
        JSON.stringify(row.headers),
        row.rawPayloadEnc,
        NOW_MS,
        NOW_MS,
        NOW_MS,
      );
    }
  } finally {
    legacy.close();
  }
  return dbPath;
}

function columnNames(handle: WebhookHubDbHandle): string[] {
  return handle.client
    .query<{ name: string }, []>('PRAGMA table_info(mail_jobs)')
    .all()
    .map((column) => column.name);
}

afterAll(() => {
  if (process.platform === 'win32') Bun.gc(true);
  for (const file of tempDatabases.splice(0)) {
    for (const suffix of ['', '-shm', '-wal']) rmSync(file + suffix, { force: true });
  }
});

describe('legacy mail_jobs schema upgrade', () => {
  it('rebuilds the drifted table, seals in-flight payloads and keeps enqueue working', () => {
    const event = makeEvent();
    const dbPath = createDriftedDb([
      {
        id: 'legacy-job',
        event,
        headers: {
          'content-type': 'application/json',
          'x-request-id': 'req-1',
          authorization: 'Bearer should-not-survive',
        },
        rawPayloadEnc: 'sealed-raw-body',
      },
    ]);

    const hub = openWebhookHubDatabase(dbPath, { encryptKey: ENCRYPT_KEY });
    try {
      const names = columnNames(hub);
      expect(names).toContain('payload_enc');
      expect(names).toContain('headers_enc');
      expect(names).not.toContain('payload_json');
      expect(names).not.toContain('headers_json');
      expect(names).not.toContain('raw_payload_enc');

      const row = hub.db.select().from(mailJobs).where(eq(mailJobs.id, 'legacy-job')).get();
      expect(row).toBeDefined();
      expect(row?.eventId).toBe(event.eventId);
      expect(row?.status).toBe('queued');
      expect(row?.payloadEnc).not.toContain('654321');
      expect(readMailJobPayload(row!, ENCRYPT_KEY).event).toEqual(event);
      expect(readMailJobHeaders(row!, ENCRYPT_KEY)).toEqual({
        'content-type': 'application/json',
        'x-request-id': 'req-1',
      });

      const indexes = hub.client
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'mail_jobs'",
        )
        .all()
        .map((index) => index.name);
      expect(indexes).toContain('uq_mail_jobs_event_attempt');
      expect(indexes).toContain('idx_mail_jobs_claim');
      expect(indexes).toContain('idx_mail_jobs_callback');
      expect(indexes).toContain('idx_mail_jobs_event');

      const nextEvent = makeEvent({ eventId: 'evt-new-1', idempotencyKey: 'mail:idem-new-1' });
      const { job, created } = enqueueMailJob(hub, {
        event: nextEvent,
        attempt: 0,
        receivedAt: nextEvent.receivedAt,
        contentType: 'application/json',
        headers: { 'x-request-id': 'req-2', authorization: 'Bearer nope' },
        nowMs: NOW_MS,
        encryptKey: ENCRYPT_KEY,
      });
      expect(created).toBe(true);
      expect(readMailJobPayload(job, ENCRYPT_KEY).event).toEqual(nextEvent);
      expect(readMailJobHeaders(job, ENCRYPT_KEY)).toEqual({ 'x-request-id': 'req-2' });
    } finally {
      hub.close();
    }

    // Reopening an upgraded database is a no-op and preserves both rows.
    const reopened = openWebhookHubDatabase(dbPath, { encryptKey: ENCRYPT_KEY });
    try {
      expect(reopened.db.select().from(mailJobs).all()).toHaveLength(2);
      const legacy = reopened.db.select().from(mailJobs).where(eq(mailJobs.id, 'legacy-job')).get();
      expect(readMailJobPayload(legacy!, ENCRYPT_KEY).event).toEqual(event);
    } finally {
      reopened.close();
    }
  });

  it('upgrades an empty legacy table without requiring the encryption key', () => {
    const dbPath = createDriftedDb([]);
    const hub = openWebhookHubDatabase(dbPath);
    try {
      expect(columnNames(hub)).toContain('payload_enc');
      const event = makeEvent();
      const { created, job } = enqueueMailJob(hub, {
        event,
        attempt: 0,
        receivedAt: event.receivedAt,
        contentType: null,
        headers: {},
        nowMs: NOW_MS,
        encryptKey: ENCRYPT_KEY,
      });
      expect(created).toBe(true);
      expect(readMailJobPayload(job, ENCRYPT_KEY).event).toEqual(event);
    } finally {
      hub.close();
    }
  });

  it('preserves completed job identity and callback state without retaining mail content', () => {
    const dbPath = createDriftedDb([
      {
        id: 'finished',
        event: makeEvent(),
        status: 'done',
        headers: { 'x-request-id': 'private' },
        rawPayloadEnc: null,
      },
    ]);
    const hub = openWebhookHubDatabase(dbPath);
    try {
      expect(hub.db.select().from(mailJobs).get()).toMatchObject({
        id: 'finished',
        status: 'done',
        callbackStatus: 'pending',
        payloadEnc: null,
        headersEnc: null,
      });
    } finally {
      hub.close();
    }
  });

  it('refuses to drop legacy plaintext rows when no encryption key is available', () => {
    const event = makeEvent();
    const dbPath = createDriftedDb([{ id: 'legacy-job', event, headers: {}, rawPayloadEnc: null }]);
    expect(() => openWebhookHubDatabase(dbPath)).toThrow(/encryption key/i);

    // The failed open must leave the legacy table intact so a keyed retry can still upgrade it.
    const hub = openWebhookHubDatabase(dbPath, { encryptKey: ENCRYPT_KEY });
    try {
      const row = hub.db.select().from(mailJobs).where(eq(mailJobs.id, 'legacy-job')).get();
      expect(readMailJobPayload(row!, ENCRYPT_KEY).event).toEqual(event);
    } finally {
      hub.close();
    }
  });

  it('leaves fresh databases on the canonical schema and enqueueable', () => {
    const hub = openWebhookHubDatabase(':memory:');
    try {
      expect(columnNames(hub)).toContain('payload_enc');
      expect(columnNames(hub)).not.toContain('payload_json');
      const event = makeEvent();
      const { created } = enqueueMailJob(hub, {
        event,
        attempt: 0,
        receivedAt: event.receivedAt,
        contentType: 'application/json',
        headers: {},
        nowMs: NOW_MS,
        encryptKey: ENCRYPT_KEY,
      });
      expect(created).toBe(true);
    } finally {
      hub.close();
    }
  });
});
