import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalEventSchema, encryptSecret } from '@mg/shared';
import { eq } from 'drizzle-orm';
import {
  mailAccounts,
  mailboxCursors,
  pollLogs,
  pushOutbox,
  type MailCollectorDbHandle,
} from '../db';
import { mailAccountSecretAad } from './probe';
import { buildMailIdempotencyKey, MailPoller, truncateMailBody } from './poller';
import type {
  ImapConnectConfig,
  MailboxState,
  MailConnection,
  MailConnectionFactory,
  MailFolderSummary,
  RawMailMessage,
} from './types';
import { createTestRuntime } from '../testing';
import type { MailCollectorRuntime } from '../runtime';

const NOW_MS = Date.parse('2026-12-12T02:00:00.000Z');

interface FakeFolder {
  uidValidity: number;
  messages: RawMailMessage[];
}

class FakeConnection implements MailConnection {
  constructor(
    private readonly folders: Map<string, FakeFolder>,
    private readonly connectConfig: ImapConnectConfig,
  ) {}

  listFolders(): Promise<MailFolderSummary[]> {
    return Promise.resolve(
      [...this.folders.entries()].map(([folderPath, folder]) => ({
        path: folderPath,
        name: folderPath,
        delimiter: '/',
        specialUse: null,
        exists: folder.messages.length,
        uidNext: maxUid(folder) + 1,
        uidValidity: folder.uidValidity,
      })),
    );
  }

  openFolder(folderPath: string): Promise<MailboxState> {
    const folder = this.folders.get(folderPath);
    if (!folder) return Promise.reject(new Error(`Unknown folder ${folderPath}`));
    return Promise.resolve({
      path: folderPath,
      exists: folder.messages.length,
      uidNext: maxUid(folder) + 1,
      uidValidity: folder.uidValidity,
    });
  }

  fetchRange(
    folderPath: string,
    fromUidInclusive: number,
    toUidInclusive: number,
  ): Promise<RawMailMessage[]> {
    const folder = this.folders.get(folderPath);
    if (!folder) return Promise.reject(new Error(`Unknown folder ${folderPath}`));
    return Promise.resolve(
      folder.messages.filter(
        (message) => message.uid >= fromUidInclusive && message.uid <= toUidInclusive,
      ),
    );
  }

  close(): Promise<void> {
    void this.connectConfig;
    return Promise.resolve();
  }
}

function maxUid(folder: FakeFolder): number {
  return folder.messages.reduce((max, message) => Math.max(max, message.uid), 0);
}

function createFakeFactory(folders: Map<string, FakeFolder>): MailConnectionFactory {
  return {
    connect: (config: ImapConnectConfig) => Promise.resolve(new FakeConnection(folders, config)),
  };
}

function mailSource(uid: number, subject: string, body: string): RawMailMessage {
  const source = [
    'From: Alert Bot <alerts@example.com>',
    'To: me@example.com',
    `Subject: ${subject}`,
    'Date: Fri, 12 Dec 2026 10:00:00 +0800',
    `Message-ID: <msg-${uid}@example.com>`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    body,
  ].join('\r\n');
  return {
    uid,
    source: Buffer.from(source, 'utf8'),
    internalDate: new Date('2026-12-12T02:00:00.000Z'),
    size: source.length,
  };
}

interface InsertAccountOptions {
  id?: string;
  folders?: string[];
  firstSyncPolicy?: 'future_only' | 'latest_n';
  latestN?: number;
  bodyMaxChars?: number;
  enabled?: boolean;
}

function insertAccount(
  db: MailCollectorDbHandle,
  encryptKey: string,
  options?: InsertAccountOptions,
): string {
  const id = options?.id ?? 'account-1';
  const nowIso = new Date(NOW_MS).toISOString();
  db.db
    .insert(mailAccounts)
    .values({
      id,
      name: 'Primary Mail',
      providerPreset: 'qq',
      emailAddress: 'me@example.com',
      imapHost: 'imap.example.com',
      imapPort: 993,
      imapSecure: true,
      username: 'me@example.com',
      secretEnc: encryptSecret(
        JSON.stringify({ password: 'mail-secret' }),
        encryptKey,
        mailAccountSecretAad(id),
      ),
      authType: 'password',
      oauthConfigEnc: null,
      hubSourceKey: 'mail-collector',
      foldersJson: JSON.stringify(options?.folders ?? ['INBOX']),
      pollIntervalSeconds: 300,
      firstSyncPolicy: options?.firstSyncPolicy ?? 'future_only',
      latestN: options?.latestN ?? 10,
      bodyMaxChars: options?.bodyMaxChars ?? 8000,
      enabled: options?.enabled ?? true,
      lastPolledAt: null,
      lastPollStatus: null,
      lastError: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();
  return id;
}

function makePoller(runtime: MailCollectorRuntime): MailPoller {
  return new MailPoller({
    db: runtime.db,
    encryptKey: runtime.secrets.encryptKey,
    imapFactory: runtime.imapFactory,
    now: runtime.now,
  });
}

const runtimes: MailCollectorRuntime[] = [];

afterEach(async () => {
  while (runtimes.length > 0) {
    const runtime = runtimes.pop();
    if (runtime) await runtime.close();
  }
});

describe('MailPoller UID cursor and outbox seam', () => {
  it('never duplicates already-fetched UIDs across repeated polls and process restarts', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mg-collector-poller-'));
    const dbPath = path.join(dir, 'mail-collector.db');
    const folders = new Map<string, FakeFolder>([
      [
        'INBOX',
        {
          uidValidity: 100,
          messages: [mailSource(1, 'One', 'first'), mailSource(2, 'Two', 'second')],
        },
      ],
    ]);
    const imapFactory = createFakeFactory(folders);
    try {
      const first = createTestRuntime({ dbPath, imapFactory, now: () => NOW_MS });
      runtimes.push(first);
      const accountId = insertAccount(first.db, first.secrets.encryptKey);
      const poller = makePoller(first);

      const baseline = await poller.pollAccount(accountId);
      expect(baseline.emittedCount).toBe(0);
      expect(first.db.db.select().from(pushOutbox).all()).toHaveLength(0);

      folders.get('INBOX')?.messages.push(mailSource(3, 'Three', 'third'));
      const collected = await poller.pollAccount(accountId);
      expect(collected.emittedCount).toBe(1);

      const rows = first.db.db.select().from(pushOutbox).all();
      expect(rows).toHaveLength(1);
      const event = canonicalEventSchema.parse(JSON.parse(rows[0]?.payloadJson ?? '{}'));
      expect(event.idempotencyKey).toBe(buildMailIdempotencyKey(accountId, 'INBOX', 100, 3));
      expect(event.sourceKey).toBe('mail-collector');
      expect(event.title).toBe('Three');
      expect(event.sender.address).toBe('alerts@example.com');

      const repeated = await poller.pollAccount(accountId);
      expect(repeated.emittedCount).toBe(0);
      expect(first.db.db.select().from(pushOutbox).all()).toHaveLength(1);
      const cursor = first.db.db
        .select()
        .from(mailboxCursors)
        .where(eq(mailboxCursors.accountId, accountId))
        .get();
      expect(cursor?.lastUid).toBe(3);

      await first.close();
      runtimes.pop();

      const restarted = createTestRuntime({ dbPath, imapFactory, now: () => NOW_MS });
      runtimes.push(restarted);
      const afterRestart = await makePoller(restarted).pollAccount(accountId);
      expect(afterRestart.emittedCount).toBe(0);
      expect(restarted.db.db.select().from(pushOutbox).all()).toHaveLength(1);
    } finally {
      while (runtimes.length > 0) {
        await runtimes.pop()?.close();
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('applies latest_n only on first sync and truncates the body to the configured limit', async () => {
    const folders = new Map<string, FakeFolder>([
      [
        'INBOX',
        {
          uidValidity: 7,
          messages: [1, 2, 3, 4, 5].map((uid) =>
            mailSource(uid, `Subject ${uid}`, 'x'.repeat(200)),
          ),
        },
      ],
    ]);
    const runtime = createTestRuntime({
      imapFactory: createFakeFactory(folders),
      now: () => NOW_MS,
    });
    runtimes.push(runtime);
    const accountId = insertAccount(runtime.db, runtime.secrets.encryptKey, {
      firstSyncPolicy: 'latest_n',
      latestN: 2,
      bodyMaxChars: 50,
    });

    const result = await makePoller(runtime).pollAccount(accountId);
    expect(result.emittedCount).toBe(2);

    const rows = runtime.db.db.select().from(pushOutbox).all();
    const events = rows.map((row) => canonicalEventSchema.parse(JSON.parse(row.payloadJson)));
    expect(events.map((event) => event.metadata.uid).sort()).toEqual([4, 5]);
    for (const event of events) {
      expect(event.content).toHaveLength(50);
      expect(event.metadata.truncated).toBe(true);
      expect(event.metadata.originalLength).toBe(200);
    }
    expect(truncateMailBody('abc', 10)).toEqual({
      content: 'abc',
      truncated: false,
      originalLength: 3,
    });
  });

  it('resets the folder baseline on UIDVALIDITY change without throwing or losing new mail', async () => {
    const folders = new Map<string, FakeFolder>([
      [
        'INBOX',
        {
          uidValidity: 100,
          messages: [mailSource(1, 'One', 'first'), mailSource(2, 'Two', 'second')],
        },
      ],
    ]);
    const runtime = createTestRuntime({
      imapFactory: createFakeFactory(folders),
      now: () => NOW_MS,
    });
    runtimes.push(runtime);
    const accountId = insertAccount(runtime.db, runtime.secrets.encryptKey);
    const poller = makePoller(runtime);

    await poller.pollAccount(accountId);
    folders.get('INBOX')?.messages.push(mailSource(3, 'Three', 'third'));
    expect((await poller.pollAccount(accountId)).emittedCount).toBe(1);

    const folder = folders.get('INBOX');
    if (!folder) throw new Error('Missing fake INBOX');
    folder.uidValidity = 200;
    folder.messages = [
      mailSource(1, 'New one', 'new first'),
      mailSource(2, 'New two', 'new second'),
    ];

    const reset = await poller.pollAccount(accountId);
    expect(reset.folders[0]?.status).toBe('uidvalidity_reset');
    expect(reset.emittedCount).toBe(0);
    const cursor = runtime.db.db
      .select()
      .from(mailboxCursors)
      .where(eq(mailboxCursors.accountId, accountId))
      .get();
    expect(cursor?.uidValidity).toBe(200);
    expect(cursor?.lastUid).toBe(2);
    const logs = runtime.db.db.select().from(pollLogs).all();
    expect(logs.some((log) => log.status === 'uidvalidity_reset')).toBe(true);

    folder.messages.push(mailSource(3, 'After reset', 'third after reset'));
    const afterReset = await poller.pollAccount(accountId);
    expect(afterReset.emittedCount).toBe(1);
    const latest = runtime.db.db.select().from(pushOutbox).orderBy(pushOutbox.createdAt).all();
    const latestEvent = canonicalEventSchema.parse(
      JSON.parse(latest[latest.length - 1]?.payloadJson ?? '{}'),
    );
    expect(latestEvent.idempotencyKey).toBe(buildMailIdempotencyKey(accountId, 'INBOX', 200, 3));
  });
});
