import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalEventSchema, encryptSecret, type MailBodyHashes } from '@mg/shared';
import { eq } from 'drizzle-orm';
import {
  mailAccounts,
  mailboxCursors,
  pollLogs,
  pushOutbox,
  type MailCollectorDbHandle,
} from '../../../src/mail/db';
import { mailAccountSecretAad } from '../../../src/mail/imap/probe';
import {
  AccountNotFoundError,
  MailPoller,
  MailReplayError,
  prunePollLogs,
} from '../../../src/mail/imap/poller';
import { truncateMailBody } from '../../../src/mail/imap/parser';
import {
  ImapConnectionError,
  type ImapConnectConfig,
  type MailboxState,
  type MailConnection,
  type MailConnectionFactory,
  type MailFolderSummary,
  type RawMailMessage,
} from '../../../src/mail/imap/types';
import { setGlobalMailProxyUrl } from '../../../src/mail/proxy';
import { createTestRuntime } from '../testing';
import type { MailCollectorRuntime } from '../../../src/mail/runtime';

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
    'To: Receiving Desk <me@example.com>',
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
  providerPreset?: string;
  secret?: string;
  folders?: string[];
  firstSyncPolicy?: 'future_only' | 'latest_n';
  latestN?: number;
  bodyMaxChars?: number;
  enabled?: boolean;
  proxyMode?: 'inherit' | 'direct' | 'custom';
  proxyUrl?: string | null;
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
      providerPreset: options?.providerPreset ?? 'qq',
      emailAddress: 'me@example.com',
      imapHost: 'imap.example.com',
      imapPort: 993,
      imapSecure: true,
      username: 'me@example.com',
      secretEnc: encryptSecret(
        JSON.stringify({ password: options?.secret ?? 'mail-secret' }),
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
      proxyMode: options?.proxyMode ?? 'inherit',
      proxyUrl: options?.proxyUrl ?? null,
      lastPolledAt: null,
      lastPollStatus: null,
      lastError: null,
      lastErrorCode: null,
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
      expect(event.metadata).toMatchObject({
        uid: 3,
        uidValidity: 100,
        accountName: 'Primary Mail',
        accountAddress: 'me@example.com',
        folder: 'INBOX',
        recipientName: 'Receiving Desk',
        recipientAddress: 'me@example.com',
      });
      expect(event.sourceKey).toBe('mail-collector');
      expect(event.title).toBe('Three');
      expect(event.sender.name).toBe('Alert Bot');
      expect(event.sender.address).toBe('alerts@example.com');

      const successLog = first.db.db
        .select()
        .from(pollLogs)
        .all()
        .find((row) => row.status === 'success');
      expect(successLog).toBeTruthy();
      expect(successLog?.trigger).toBe('poll');
      expect(successLog?.connectMs).toBeGreaterThanOrEqual(0);
      expect(successLog?.openFolderMs).toBeGreaterThanOrEqual(0);
      expect(successLog?.fetchMs).toBeGreaterThanOrEqual(0);
      expect(successLog?.parseMs).toBeGreaterThanOrEqual(0);
      expect(successLog?.persistMs).toBeGreaterThanOrEqual(0);
      expect(rows[0]?.pollLogId).toBe(successLog?.id ?? null);
      const loggedMessages = JSON.parse(successLog?.messagesJson ?? '[]') as Array<{
        uid: number;
        eventId: string;
        outboxId: string | null;
        parseMs: number;
        emitted: boolean;
      }>;
      expect(loggedMessages).toHaveLength(1);
      expect(loggedMessages[0]).toMatchObject({
        uid: 3,
        eventId: event.eventId,
        outboxId: rows[0]?.id ?? null,
        emitted: true,
      });
      expect(loggedMessages[0]?.parseMs).toBeGreaterThanOrEqual(0);
      expect(event.metadata.mailSync).toMatchObject({
        pollLogId: successLog?.id,
        syncDurationMs: successLog?.durationMs,
        batchFetchedCount: 1,
        batchEmittedCount: 1,
        batchIndex: 0,
      });
      expect(
        (event.metadata.mailSync as { parseMs?: number } | undefined)?.parseMs,
      ).toBeGreaterThanOrEqual(0);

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

      const backlog = Array.from({ length: 32 }, (_, i) =>
        mailSource(4 + i, `Offline ${i}`, `Message ${i}`),
      );
      folders.get('INBOX')?.messages.push(...backlog);
      const restarted = createTestRuntime({ dbPath, imapFactory, now: () => NOW_MS });
      runtimes.push(restarted);
      const resumed = makePoller(restarted);
      const afterRestart = await resumed.pollAccount(accountId);
      expect(afterRestart.emittedCount).toBe(backlog.length);
      expect((await resumed.pollAccount(accountId)).emittedCount).toBe(0);
      expect(restarted.db.db.select().from(pushOutbox).all()).toHaveLength(1 + backlog.length);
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

  it('normalizes a stored Gmail app password with spaces before connecting', async () => {
    const folders = new Map<string, FakeFolder>([['INBOX', { uidValidity: 100, messages: [] }]]);
    let seenSecret = '';
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      imapFactory: {
        connect: (config: ImapConnectConfig) => {
          seenSecret = config.password;
          return Promise.resolve(new FakeConnection(folders, config));
        },
      },
    });
    runtimes.push(runtime);
    const accountId = insertAccount(runtime.db, runtime.secrets.encryptKey, {
      providerPreset: 'gmail',
      secret: 'aaaa bbbb cccc dddd',
    });

    const result = await makePoller(runtime).pollAccount(accountId);
    expect(result.folders[0]?.status).toBe('baseline');
    expect(seenSecret).toBe('aaaabbbbccccdddd');
  });

  it('queues overlapping labels once while advancing each folder cursor', async () => {
    const original = mailSource(1, 'Alert', 'body');
    const folders = new Map<string, FakeFolder>([
      ['INBOX', { uidValidity: 100, messages: [original] }],
      ['[Gmail]/All Mail', { uidValidity: 200, messages: [{ ...original, uid: 42 }] }],
    ]);
    const runtime = createTestRuntime({
      imapFactory: createFakeFactory(folders),
      now: () => NOW_MS,
    });
    runtimes.push(runtime);
    const accountId = insertAccount(runtime.db, runtime.secrets.encryptKey, {
      folders: [...folders.keys()],
      firstSyncPolicy: 'latest_n',
    });
    const result = await makePoller(runtime).pollAccount(accountId);
    expect(result.emittedCount).toBe(1);
    expect(runtime.db.db.select().from(pushOutbox).all()).toHaveLength(1);
    const cursors = runtime.db.db.select().from(mailboxCursors).all();
    expect(cursors.map((cursor) => cursor.lastUid).sort((a, b) => a - b)).toEqual([1, 42]);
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

    folder.messages.push({ ...mailSource(4, 'After reset', 'third after reset'), uid: 3 });
    const afterReset = await poller.pollAccount(accountId);
    expect(afterReset.emittedCount).toBe(1);
    const latest = runtime.db.db.select().from(pushOutbox).orderBy(pushOutbox.createdAt).all();
    const latestEvent = canonicalEventSchema.parse(
      JSON.parse(latest[latest.length - 1]?.payloadJson ?? '{}'),
    );
    expect(latestEvent.metadata).toMatchObject({ uid: 3, uidValidity: 200 });
  });

  it('applies the global proxy to inherited accounts and honours direct and custom overrides', async () => {
    const folders = new Map<string, FakeFolder>([['INBOX', { uidValidity: 100, messages: [] }]]);
    const seen: Array<string | null> = [];
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      imapFactory: {
        connect: (config: ImapConnectConfig) => {
          seen.push(config.proxyUrl);
          return Promise.resolve(new FakeConnection(folders, config));
        },
      },
    });
    runtimes.push(runtime);
    const inheritId = insertAccount(runtime.db, runtime.secrets.encryptKey, { id: 'inherit' });
    const directId = insertAccount(runtime.db, runtime.secrets.encryptKey, {
      id: 'direct',
      proxyMode: 'direct',
    });
    const customId = insertAccount(runtime.db, runtime.secrets.encryptKey, {
      id: 'custom',
      proxyMode: 'custom',
      proxyUrl: 'http://10.0.0.2:8080',
    });
    setGlobalMailProxyUrl(runtime.db, 'http://127.0.0.1:7890');

    const poller = makePoller(runtime);
    await poller.pollAccount(inheritId);
    expect(seen[seen.length - 1]).toBe('http://127.0.0.1:7890');
    await poller.pollAccount(directId);
    expect(seen[seen.length - 1]).toBeNull();
    await poller.pollAccount(customId);
    expect(seen[seen.length - 1]).toBe('http://10.0.0.2:8080');
  });

  it('rejects a custom-proxy account without a URL instead of connecting directly', async () => {
    const folders = new Map<string, FakeFolder>([['INBOX', { uidValidity: 100, messages: [] }]]);
    let connectCount = 0;
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      imapFactory: {
        connect: (config: ImapConnectConfig) => {
          connectCount += 1;
          return Promise.resolve(new FakeConnection(folders, config));
        },
      },
    });
    runtimes.push(runtime);
    const accountId = insertAccount(runtime.db, runtime.secrets.encryptKey, {
      id: 'broken-proxy',
      proxyMode: 'custom',
      proxyUrl: null,
    });

    const failure = await makePoller(runtime)
      .pollAccount(accountId)
      .catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(ImapConnectionError);
    expect((failure as ImapConnectionError).code).toBe('proxy_error');
    expect(connectCount).toBe(0);

    const row = runtime.db.db
      .select()
      .from(mailAccounts)
      .where(eq(mailAccounts.id, accountId))
      .get();
    expect(row?.lastErrorCode).toBe('proxy_error');
  });

  it('records a timeout failure code for localized diagnostics', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      imapFactory: {
        connect: () =>
          Promise.reject(
            new ImapConnectionError('Failed to establish connection in required time', 'timeout'),
          ),
      },
    });
    runtimes.push(runtime);
    const accountId = insertAccount(runtime.db, runtime.secrets.encryptKey, {
      id: 'timeout-proxy',
    });

    const failure = await makePoller(runtime)
      .pollAccount(accountId)
      .catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(ImapConnectionError);
    expect((failure as ImapConnectionError).code).toBe('timeout');

    const row = runtime.db.db
      .select()
      .from(mailAccounts)
      .where(eq(mailAccounts.id, accountId))
      .get();
    expect(row?.lastErrorCode).toBe('timeout');
  });

  it('fingerprints the full body before truncation so shared prefixes do not collide', async () => {
    const prefix = 'p'.repeat(8000);
    const bodies = [`${prefix}tail-one`, `${prefix}tail-two`];
    const folders = new Map<string, FakeFolder>([
      [
        'INBOX',
        {
          uidValidity: 50,
          messages: bodies.map((body, index) => mailSource(index + 1, `Long ${index + 1}`, body)),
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
      bodyMaxChars: 8000,
    });

    await makePoller(runtime).pollAccount(accountId);
    const rows = runtime.db.db.select().from(pushOutbox).all();
    const events = rows
      .map((row) => canonicalEventSchema.parse(JSON.parse(row.payloadJson)))
      .sort((a, b) => Number(a.metadata.uid) - Number(b.metadata.uid));

    expect(events.map((event) => event.content)).toEqual([prefix, prefix]);
    events.forEach((event, index) => {
      const body = bodies[index] ?? '';
      const hashes = event.metadata.bodyHashes as MailBodyHashes;
      expect(event.metadata.truncated).toBe(true);
      expect(hashes.exact).toBe(createHash('sha256').update(body).digest('hex'));
      expect(hashes.normalized).toBe(hashes.exact);
      expect(hashes.exactUnquoted).toBe(hashes.exact);
      expect(hashes.normalizedUnquoted).toBe(hashes.normalized);
    });
    const [firstEvent, secondEvent] = events;
    expect(firstEvent).toBeDefined();
    expect(secondEvent).toBeDefined();
    expect((firstEvent!.metadata.bodyHashes as MailBodyHashes).exact).not.toBe(
      (secondEvent!.metadata.bodyHashes as MailBodyHashes).exact,
    );
  });

  it('emits unquoted variants that let a forwarded copy match the plain body', async () => {
    const body = 'Your verification code is 123456.';
    const forwarded = [
      '---------- Forwarded message ---------',
      'From: Google <no-reply@google.com>',
      'Date: Mon, 1 Jan 2026 10:00:00 +0800',
      'Subject: Fwd: Your verification code',
      'To: me@163.com',
      '',
      body,
    ].join('\r\n');
    const folders = new Map<string, FakeFolder>([
      [
        'INBOX',
        {
          uidValidity: 60,
          messages: [mailSource(1, 'Plain', body), mailSource(2, 'Fwd: Plain', forwarded)],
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
    });

    await makePoller(runtime).pollAccount(accountId);
    const events = runtime.db.db
      .select()
      .from(pushOutbox)
      .all()
      .map((row) => canonicalEventSchema.parse(JSON.parse(row.payloadJson)))
      .sort((a, b) => Number(a.metadata.uid) - Number(b.metadata.uid));
    const plain = events[0]?.metadata.bodyHashes as MailBodyHashes;
    const quoted = events[1]?.metadata.bodyHashes as MailBodyHashes;

    expect(quoted.exact).not.toBe(plain.exact);
    expect(quoted.exactUnquoted).toBe(plain.exact);
    expect(quoted.normalizedUnquoted).toBe(plain.normalized);
  });

  it('hashes the HTML fallback and omits fingerprints for empty bodies', async () => {
    function rawSource(uid: number, contentType: string, body: string): RawMailMessage {
      const source = [
        'From: Alert Bot <alerts@example.com>',
        'To: me@example.com',
        `Subject: Source ${uid}`,
        'Date: Fri, 12 Dec 2026 10:00:00 +0800',
        `Message-ID: <raw-${uid}@example.com>`,
        `Content-Type: ${contentType}`,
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

    const folders = new Map<string, FakeFolder>([
      [
        'INBOX',
        {
          uidValidity: 70,
          messages: [
            rawSource(1, 'text/html; charset=utf-8', '<p>Your code is <strong>123456</strong></p>'),
            rawSource(2, 'text/plain; charset=utf-8', ''),
          ],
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
    });

    await makePoller(runtime).pollAccount(accountId);
    const events = runtime.db.db
      .select()
      .from(pushOutbox)
      .all()
      .map((row) => canonicalEventSchema.parse(JSON.parse(row.payloadJson)))
      .sort((a, b) => Number(a.metadata.uid) - Number(b.metadata.uid));

    const htmlHashes = events[0]?.metadata.bodyHashes as MailBodyHashes;
    expect(htmlHashes.normalized).toBe(
      createHash('sha256').update('Your code is 123456').digest('hex'),
    );
    expect(events[1]?.metadata).not.toHaveProperty('bodyHashes');
  });

  it('skips persisting empty success polls while still recording message polls and errors', async () => {
    let clock = NOW_MS;
    let shouldFail = false;
    const folders = new Map<string, FakeFolder>([
      ['INBOX', { uidValidity: 100, messages: [mailSource(1, 'Initial', 'initial')] }],
    ]);
    const runtime = createTestRuntime({
      now: () => clock,
      imapFactory: {
        connect: (config: ImapConnectConfig) => {
          const base = new FakeConnection(folders, config);
          if (shouldFail) {
            base.openFolder = () => Promise.reject(new Error('IMAP folder timeout'));
          }
          return Promise.resolve(base);
        },
      },
    });
    runtimes.push(runtime);
    const accountId = insertAccount(runtime.db, runtime.secrets.encryptKey);
    const poller = makePoller(runtime);

    // Baseline poll is recorded.
    await poller.pollAccount(accountId);
    expect(runtime.db.db.select().from(pollLogs).all()).toHaveLength(1);

    // Subsequent empty success polls are not persisted, while account lastPolledAt still updates.
    clock += 60_000;
    const emptyResult = await poller.pollAccount(accountId);
    expect(emptyResult.fetchedCount).toBe(0);
    expect(emptyResult.emittedCount).toBe(0);
    expect(runtime.db.db.select().from(pollLogs).all()).toHaveLength(1);
    const accountAfterEmpty = runtime.db.db
      .select()
      .from(mailAccounts)
      .where(eq(mailAccounts.id, accountId))
      .get();
    expect(accountAfterEmpty?.lastPolledAt).toBe(new Date(clock).toISOString());
    expect(accountAfterEmpty?.lastPollStatus).toBe('success');

    // Poll with a new message is recorded.
    clock += 60_000;
    folders.get('INBOX')?.messages.push(mailSource(2, 'New mail', 'hello'));
    await poller.pollAccount(accountId);
    expect(runtime.db.db.select().from(pollLogs).all()).toHaveLength(2);

    // Poll error is recorded.
    clock += 60_000;
    shouldFail = true;
    await poller.pollAccount(accountId);
    const finalLogs = runtime.db.db.select().from(pollLogs).all();
    expect(finalLogs).toHaveLength(3);
    expect(finalLogs.map((l) => l.status)).toEqual(['baseline', 'success', 'error']);
  });

  it('prunes poll_logs to keep only the newest maxPollLogs rows', async () => {
    let clock = NOW_MS;
    const folders = new Map<string, FakeFolder>([
      ['INBOX', { uidValidity: 100, messages: [mailSource(1, 'Init', 'init')] }],
    ]);
    const runtime = createTestRuntime({
      now: () => clock,
      imapFactory: createFakeFactory(folders),
    });
    runtimes.push(runtime);
    const accountId = insertAccount(runtime.db, runtime.secrets.encryptKey);
    const poller = new MailPoller({
      db: runtime.db,
      encryptKey: runtime.secrets.encryptKey,
      imapFactory: runtime.imapFactory,
      now: runtime.now,
      maxPollLogs: 3,
    });

    await poller.pollAccount(accountId);
    for (let uid = 2; uid <= 6; uid += 1) {
      clock += 60_000;
      folders.get('INBOX')?.messages.push(mailSource(uid, `Msg ${uid}`, `body ${uid}`));
      await poller.pollAccount(accountId);
    }

    const retained = runtime.db.db
      .select()
      .from(pollLogs)
      .all()
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    expect(retained).toHaveLength(3);
    expect(retained.map((row) => row.startedAt)).toEqual([
      new Date(NOW_MS + 3 * 60_000).toISOString(),
      new Date(NOW_MS + 4 * 60_000).toISOString(),
      new Date(NOW_MS + 5 * 60_000).toISOString(),
    ]);

    expect(prunePollLogs(runtime.db, 2)).toBe(1);
    expect(runtime.db.db.select().from(pollLogs).all()).toHaveLength(2);
  });

  it('preserves envelope, decoded text body, and attachment summaries for selectively fetched and attachment-only mail', async () => {
    const folders = new Map<string, FakeFolder>([
      [
        'INBOX',
        {
          uidValidity: 100,
          messages: [
            {
              uid: 1,
              source: Buffer.from(
                [
                  'MIME-Version: 1.0',
                  'Content-Type: text/plain; charset="utf-8"',
                  'Content-Transfer-Encoding: base64',
                  '',
                  Buffer.from('请查收 5 月份电子发票。', 'utf8').toString('base64'),
                ].join('\r\n'),
                'utf8',
              ),
              internalDate: new Date('2026-12-23T08:00:00.000Z'),
              size: 25 * 1024 * 1024,
              envelope: {
                subject: '5月电子发票',
                fromName: '财务部',
                fromAddress: 'billing@example.com',
                toName: '收件人',
                toAddress: 'me@example.com',
                date: new Date('2026-12-23T08:00:00.000Z'),
                messageId: '<inv-1@example.com>',
              },
              attachments: [
                { filename: '发票.pdf', contentType: 'application/pdf', size: 327_680 },
                { filename: '明细.xlsx', contentType: 'application/vnd.ms-excel', size: 1_258_291 },
              ],
            },
            {
              uid: 2,
              source: Buffer.alloc(0),
              internalDate: new Date('2026-12-23T08:01:00.000Z'),
              size: 18 * 1024 * 1024,
              envelope: {
                subject: '仅附件扫描件',
                fromName: 'Scanner',
                fromAddress: 'scan@example.com',
                toName: null,
                toAddress: 'me@example.com',
                date: new Date('2026-12-23T08:01:00.000Z'),
                messageId: '<scan-2@example.com>',
              },
              attachments: [
                { filename: 'scan.pdf', contentType: 'application/pdf', size: 12_000_000 },
              ],
            },
          ],
        },
      ],
    ]);

    const runtime = createTestRuntime({
      now: () => NOW_MS,
      imapFactory: createFakeFactory(folders),
    });
    runtimes.push(runtime);
    const accountId = insertAccount(runtime.db, runtime.secrets.encryptKey, {
      firstSyncPolicy: 'latest_n',
      latestN: 5,
    });
    await runtime.poller.pollAccount(accountId);

    const rows = runtime.db.db.select().from(pushOutbox).all();
    expect(rows).toHaveLength(2);
    const events = rows
      .map((row) => canonicalEventSchema.parse(JSON.parse(row.payloadJson)))
      .sort((a, b) => Number(a.metadata.uid) - Number(b.metadata.uid));

    expect(events[0]?.title).toBe('5月电子发票');
    expect(events[0]?.sender).toEqual({ name: '财务部', address: 'billing@example.com' });
    expect(events[0]?.content).toBe('请查收 5 月份电子发票。');
    expect(events[0]?.metadata.attachmentCount).toBe(2);
    expect(events[0]?.metadata.attachments).toEqual([
      { filename: '发票.pdf', contentType: 'application/pdf', size: 327_680 },
      { filename: '明细.xlsx', contentType: 'application/vnd.ms-excel', size: 1_258_291 },
    ]);
    expect(events[0]?.metadata.parseError).toBeNull();

    expect(events[1]?.title).toBe('仅附件扫描件');
    expect(events[1]?.content).toBe('');
    expect(events[1]?.metadata.attachmentCount).toBe(1);
    expect(events[1]?.metadata.attachments).toEqual([
      { filename: 'scan.pdf', contentType: 'application/pdf', size: 12_000_000 },
    ]);
    expect(events[1]?.metadata.parseError).toBeNull();
  });

  it('replays a single IMAP message from fetch and parse into a new outbox row without moving cursors', async () => {
    const folders = new Map<string, FakeFolder>([
      [
        'INBOX',
        {
          uidValidity: 42,
          messages: [mailSource(10, 'Initial subject', 'Initial body content')],
        },
      ],
    ]);

    const runtime = createTestRuntime({
      now: () => NOW_MS,
      imapFactory: createFakeFactory(folders),
    });
    runtimes.push(runtime);
    const accountId = insertAccount(runtime.db, runtime.secrets.encryptKey, {
      firstSyncPolicy: 'latest_n',
      latestN: 5,
    });
    await runtime.poller.pollAccount(accountId);

    const originalRow = runtime.db.db.select().from(pushOutbox).all()[0];
    expect(originalRow).toBeDefined();
    const originalEvent = canonicalEventSchema.parse(JSON.parse(originalRow!.payloadJson));
    const cursorBefore = runtime.db.db
      .select()
      .from(mailboxCursors)
      .where(eq(mailboxCursors.accountId, accountId))
      .get();

    // Update message content on the fake IMAP server to prove replay re-fetches and re-parses.
    folders.get('INBOX')!.messages = [mailSource(10, 'Reparsed subject', 'Fresh body content')];

    const replayed = await runtime.poller.replayMessage({
      accountId,
      folder: 'INBOX',
      uid: 10,
      uidValidity: 42,
      sourceEventId: originalEvent.eventId,
    });

    expect(replayed.event.eventId).not.toBe(originalEvent.eventId);
    expect(replayed.event.idempotencyKey).not.toBe(originalEvent.idempotencyKey);
    expect(replayed.event.idempotencyKey).toContain(':replay:');
    expect(replayed.event.title).toBe('Reparsed subject');
    expect(replayed.event.content).toBe('Fresh body content');
    expect(replayed.event.metadata.replay).toBe(true);
    expect(replayed.event.metadata.replayedFromEventId).toBe(originalEvent.eventId);
    expect(replayed.event.metadata.uid).toBe(10);
    expect(replayed.event.metadata.uidValidity).toBe(42);
    expect(replayed.job.id).not.toBe(originalRow!.id);
    expect(replayed.job.status).toBe('pending');

    const allRows = runtime.db.db.select().from(pushOutbox).all();
    expect(allRows).toHaveLength(2);

    const cursorAfter = runtime.db.db
      .select()
      .from(mailboxCursors)
      .where(eq(mailboxCursors.accountId, accountId))
      .get();
    expect(cursorAfter).toEqual(cursorBefore);

    const expectError = async (promise: Promise<unknown>): Promise<unknown> => {
      try {
        await promise;
      } catch (err) {
        return err;
      }
      throw new Error('Expected promise to reject');
    };

    const notFoundErr = await expectError(
      runtime.poller.replayMessage({
        accountId,
        folder: 'INBOX',
        uid: 999,
        uidValidity: 42,
      }),
    );
    expect(notFoundErr).toBeInstanceOf(MailReplayError);
    expect((notFoundErr as MailReplayError).code).toBe('message_not_found');

    const mismatchErr = await expectError(
      runtime.poller.replayMessage({
        accountId,
        folder: 'INBOX',
        uid: 10,
        uidValidity: 99,
      }),
    );
    expect(mismatchErr).toBeInstanceOf(MailReplayError);
    expect((mismatchErr as MailReplayError).code).toBe('uidvalidity_mismatch');

    const missingAccountErr = await expectError(
      runtime.poller.replayMessage({
        accountId: 'missing-account',
        folder: 'INBOX',
        uid: 10,
      }),
    );
    expect(missingAccountErr).toBeInstanceOf(AccountNotFoundError);

    runtime.db.db
      .update(mailAccounts)
      .set({ enabled: false })
      .where(eq(mailAccounts.id, accountId))
      .run();

    // Disabling an account pauses polling only; manual single-message IMAP replay still runs.
    const replayedWhileDisabled = await runtime.poller.replayMessage({
      accountId,
      folder: 'INBOX',
      uid: 10,
      uidValidity: 42,
    });
    expect(replayedWhileDisabled.event.title).toBe('Reparsed subject');
    expect(replayedWhileDisabled.job.status).toBe('pending');
  });
});
