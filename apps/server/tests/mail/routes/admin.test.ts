import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'bun:test';
import { decryptSecret, INTERNAL_MAIL_SOURCE_KEY, writeGlobalProxyUrl } from '@mg/shared';
import { eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { mailAccounts, pushOutbox } from '../../../src/mail/db';
import { mailAccountSecretAad } from '../../../src/mail/imap/probe';
import {
  ImapConnectionError,
  type ImapConnectConfig,
  type MailboxState,
  type MailConnection,
  type MailConnectionFactory,
  type MailFolderSummary,
  type RawMailMessage,
} from '../../../src/mail/imap/types';
import type { MailCollectorRuntime } from '../../../src/mail/runtime';
import { createTestApp, createTestRuntime, loginAsAdmin } from '../testing';

const NOW_MS = Date.parse('2026-12-12T02:00:00.000Z');

interface FakeFolder {
  uidValidity: number;
  messages: RawMailMessage[];
}

function maxUid(folder: FakeFolder): number {
  return folder.messages.reduce((max, message) => Math.max(max, message.uid), 0);
}

class FakeConnection implements MailConnection {
  constructor(
    private readonly folders: Map<string, FakeFolder>,
    private readonly config: ImapConnectConfig,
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
    void this.config;
    return Promise.resolve(
      folder.messages.filter(
        (message) => message.uid >= fromUidInclusive && message.uid <= toUidInclusive,
      ),
    );
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

function createFakeFactory(
  folders: Map<string, FakeFolder>,
  onConnect?: (config: ImapConnectConfig) => void,
): MailConnectionFactory {
  return {
    connect: (config: ImapConnectConfig) => {
      onConnect?.(config);
      return Promise.resolve(new FakeConnection(folders, config));
    },
  };
}

function mailSource(uid: number, subject: string, body: string): RawMailMessage {
  const source = [
    'From: Alert Bot <alerts@example.com>',
    'To: me@example.com',
    `Subject: ${subject}`,
    'Date: Fri, 12 Dec 2026 10:00:00 +0800',
    'Content-Type: text/plain; charset=utf-8',
    '',
    body,
  ].join('\r\n');
  return {
    uid,
    source: Buffer.from(source, 'utf8'),
    internalDate: new Date(NOW_MS),
    size: source.length,
  };
}

const accountPayload = {
  name: 'Primary Mail',
  providerPreset: 'qq',
  emailAddress: 'me@example.com',
  imapHost: 'imap.example.com',
  imapPort: 993,
  imapSecure: true,
  username: 'me@example.com',
  password: 'mail-secret',
  hubSourceKey: 'custom-legacy',
  folders: ['INBOX'],
  pollIntervalSeconds: 300,
  firstSyncPolicy: 'future_only',
  latestN: 10,
  bodyMaxChars: 8000,
  enabled: true,
};

const runtimes: MailCollectorRuntime[] = [];

afterEach(async () => {
  while (runtimes.length > 0) {
    const runtime = runtimes.pop();
    if (runtime) await runtime.close();
  }
});

async function createHarness(options?: {
  folders?: Map<string, FakeFolder>;
  onConnect?: (config: ImapConnectConfig) => void;
}): Promise<{
  runtime: MailCollectorRuntime;
  app: Hono;
  cookie: string;
  folders: Map<string, FakeFolder>;
}> {
  const folders =
    options?.folders ??
    new Map<string, FakeFolder>([
      ['INBOX', { uidValidity: 100, messages: [mailSource(1, 'Existing', 'first')] }],
    ]);
  const runtime = createTestRuntime({
    now: () => NOW_MS,
    imapFactory: createFakeFactory(folders, options?.onConnect),
  });
  runtimes.push(runtime);
  const app = createTestApp(runtime);
  const cookie = await loginAsAdmin(app);
  return { runtime, app, cookie, folders };
}

function jsonHeaders(cookie: string): Record<string, string> {
  return { cookie, 'content-type': 'application/json' };
}

describe('mail-collector admin HTTP seams', () => {
  it('runs behind the hub admin app, preserves a blank password on edit and never returns stored secrets', async () => {
    const { runtime, app, cookie } = await createHarness();

    expect((await app.request('/api/health')).status).toBe(200);
    // Auth is owned by the single hub admin app; the mounted module app answers directly.
    expect((await app.request('/api/accounts')).status).toBe(200);
    expect((await app.request('/api/auth/login', { method: 'POST' })).status).toBe(404);

    const presetsRes = await app.request('/api/presets', { headers: { cookie } });
    expect(presetsRes.status).toBe(200);
    const presets = (await presetsRes.json()) as { presets: { id: string }[] };
    expect(presets.presets.map((preset) => preset.id)).toContain('qq');

    const createdRes = await app.request('/api/accounts', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify(accountPayload),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as {
      account: Record<string, unknown> & { id: string };
    };
    expect(created.account.id).toBeString();
    expect(created.account.hasSecret).toBe(true);
    expect(created.account).not.toHaveProperty('secretEnc');
    expect(created.account).not.toHaveProperty('hubSourceKey');
    expect(JSON.stringify(created)).not.toContain('mail-secret');

    const accountId = created.account.id;
    const stored = runtime.db.db
      .select()
      .from(mailAccounts)
      .where(eq(mailAccounts.id, accountId))
      .get();
    expect(stored?.hubSourceKey).toBe(INTERNAL_MAIL_SOURCE_KEY);
    expect(stored?.secretEnc).toBeString();
    const decrypted = JSON.parse(
      decryptSecret(
        stored?.secretEnc ?? '',
        runtime.secrets.encryptKey,
        mailAccountSecretAad(accountId),
      ),
    ) as { password: string };
    expect(decrypted.password).toBe('mail-secret');

    const blankPatch = await app.request(`/api/accounts/${accountId}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ password: '   ', name: 'Renamed' }),
    });
    expect(blankPatch.status).toBe(200);
    const preserved = runtime.db.db
      .select()
      .from(mailAccounts)
      .where(eq(mailAccounts.id, accountId))
      .get();
    expect(preserved?.secretEnc).toBe(stored?.secretEnc);
    expect(preserved?.name).toBe('Renamed');

    const replacedPatch = await app.request(`/api/accounts/${accountId}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ password: 'new-mail-secret' }),
    });
    expect(replacedPatch.status).toBe(200);
    const replaced = runtime.db.db
      .select()
      .from(mailAccounts)
      .where(eq(mailAccounts.id, accountId))
      .get();
    expect(replaced?.secretEnc).not.toBe(stored?.secretEnc);
    const newDecrypted = JSON.parse(
      decryptSecret(
        replaced?.secretEnc ?? '',
        runtime.secrets.encryptKey,
        mailAccountSecretAad(accountId),
      ),
    ) as { password: string };
    expect(newDecrypted.password).toBe('new-mail-secret');

    const storedProbe = await app.request(`/api/accounts/${accountId}/probe`, {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({}),
    });
    expect(storedProbe.status).toBe(200);
    expect(((await storedProbe.json()) as { folders: { path: string }[] }).folders[0]?.path).toBe(
      'INBOX',
    );
  });

  it('creates a Gmail account from email and app password and normalizes pasted spaces', async () => {
    const { runtime, app, cookie } = await createHarness();
    const createdRes = await app.request('/api/accounts', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        providerPreset: 'gmail',
        emailAddress: 'a@gmail.com',
        password: 'aaaaaaaa bbbb cccc dddd',
      }),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as {
      account: Record<string, unknown> & { id: string };
    };
    expect(created.account).toMatchObject({
      providerPreset: 'gmail',
      emailAddress: 'a@gmail.com',
      name: 'a@gmail.com',
      username: 'a@gmail.com',
      imapHost: 'imap.gmail.com',
      imapPort: 993,
      imapSecure: true,
    });

    const stored = runtime.db.db
      .select()
      .from(mailAccounts)
      .where(eq(mailAccounts.id, created.account.id))
      .get();
    const decrypted = JSON.parse(
      decryptSecret(
        stored?.secretEnc ?? '',
        runtime.secrets.encryptKey,
        mailAccountSecretAad(created.account.id),
      ),
    ) as { password: string };
    expect(decrypted.password).toBe('aaaaaaaabbbbccccdddd');

    const patchedRes = await app.request(`/api/accounts/${created.account.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ password: 'wwww xxxx yyyy zzzz' }),
    });
    expect(patchedRes.status).toBe(200);
    const patched = runtime.db.db
      .select()
      .from(mailAccounts)
      .where(eq(mailAccounts.id, created.account.id))
      .get();
    const patchedSecret = JSON.parse(
      decryptSecret(
        patched?.secretEnc ?? '',
        runtime.secrets.encryptKey,
        mailAccountSecretAad(created.account.id),
      ),
    ) as { password: string };
    expect(patchedSecret.password).toBe('wwwwxxxxyyyyzzzz');
  });

  it('still requires an explicit host for a custom IMAP server', async () => {
    const { app, cookie } = await createHarness();
    const res = await app.request('/api/accounts', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        emailAddress: 'a@gmail.com',
        password: 'fake-auth-code',
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues?: { path: string }[] };
    expect(body.issues?.some((issue) => issue.path === 'imapHost')).toBe(true);
  });

  it('normalizes app password whitespace before probing and reading stored secrets', async () => {
    const seen: string[] = [];
    const { app, cookie } = await createHarness({
      onConnect: (config) => {
        seen.push(config.password);
      },
    });
    const probeRes = await app.request('/api/accounts/probe', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        providerPreset: 'gmail',
        imapHost: 'imap.gmail.com',
        imapPort: 993,
        imapSecure: true,
        username: 'a@gmail.com',
        password: 'iiii jjjj kkkk',
      }),
    });
    expect(probeRes.status).toBe(200);

    const createdRes = await app.request('/api/accounts', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        providerPreset: 'gmail',
        emailAddress: 'a@gmail.com',
        password: 'eeee ffff gggg hhhh',
      }),
    });
    const createdBody = (await createdRes.json()) as { account: { id: string } };
    const accountId = createdBody.account.id;
    const storedProbe = await app.request(`/api/accounts/${accountId}/probe`, {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({}),
    });
    expect(storedProbe.status).toBe(200);
    expect(seen).toEqual(['iiiijjjjkkkk', 'eeeeffffgggghhhh']);
  });

  it('probes folders without saving and returns structured auth/TLS failures', async () => {
    const { app, cookie } = await createHarness();
    const probeRes = await app.request('/api/accounts/probe', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        imapHost: 'imap.example.com',
        imapPort: 993,
        imapSecure: true,
        username: 'me@example.com',
        password: 'mail-secret',
      }),
    });
    expect(probeRes.status).toBe(200);
    const probe = (await probeRes.json()) as {
      folders: { path: string; uidNext: number; uidValidity: number }[];
      latencyMs: number;
    };
    expect(probe.folders).toHaveLength(1);
    expect(probe.folders[0]?.path).toBe('INBOX');
    expect(probe.folders[0]?.uidNext).toBe(2);
    expect(probe.folders[0]?.uidValidity).toBe(100);
    expect(probe.latencyMs).toBe(0);

    const failingRuntime = createTestRuntime({
      now: () => NOW_MS,
      imapFactory: {
        connect: () => Promise.reject(new ImapConnectionError('Login rejected', 'auth_failed')),
      },
    });
    runtimes.push(failingRuntime);
    const failingApp = createTestApp(failingRuntime);
    const failingCookie = await loginAsAdmin(failingApp);
    const authFailure = await failingApp.request('/api/accounts/probe', {
      method: 'POST',
      headers: jsonHeaders(failingCookie),
      body: JSON.stringify({
        imapHost: 'imap.example.com',
        imapPort: 993,
        imapSecure: true,
        username: 'me@example.com',
        password: 'wrong',
      }),
    });
    expect(authFailure.status).toBe(400);
    const authBody = (await authFailure.json()) as { ok: boolean; code: string; error: string };
    expect(authBody).toMatchObject({ ok: false, code: 'auth_failed', error: 'Login rejected' });

    const tlsRuntime = createTestRuntime({
      now: () => NOW_MS,
      imapFactory: {
        connect: () => Promise.reject(new ImapConnectionError('Certificate expired', 'tls_error')),
      },
    });
    runtimes.push(tlsRuntime);
    const tlsApp = createTestApp(tlsRuntime);
    const tlsCookie = await loginAsAdmin(tlsApp);
    const tlsFailure = await tlsApp.request('/api/accounts/probe', {
      method: 'POST',
      headers: jsonHeaders(tlsCookie),
      body: JSON.stringify({
        imapHost: 'imap.example.com',
        imapPort: 993,
        imapSecure: true,
        username: 'me@example.com',
        password: 'wrong',
      }),
    });
    expect(tlsFailure.status).toBe(502);
    expect(((await tlsFailure.json()) as { code: string }).code).toBe('tls_error');
  });

  it('serves the console during parsing and commits the poll after the caller disconnects', async () => {
    const controller = new AbortController();
    const connected = Promise.withResolvers<void>();
    const { app, cookie, runtime } = await createHarness({
      onConnect: () => {
        controller.abort();
        connected.resolve();
      },
    });
    const created = await app.request('/api/accounts', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ ...accountPayload, firstSyncPolicy: 'latest_n' }),
    });
    const { account } = (await created.json()) as { account: { id: string } };
    const poll = app.request(`/api/accounts/${account.id}/poll`, {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: '{}',
      signal: controller.signal,
    });
    await connected.promise;
    expect(controller.signal.aborted).toBe(true);
    expect((await app.request('/api/overview', { headers: { cookie } })).status).toBe(404);
    expect(runtime.db.db.select().from(pushOutbox).all()).toHaveLength(0);
    expect((await poll).status).toBe(200);
    expect((await app.request('/api/outbox?status=pending', { headers: { cookie } })).status).toBe(
      404,
    );
    const pendingRows = runtime.db.db.select().from(pushOutbox).all();
    expect(pendingRows).toHaveLength(1);
    expect(JSON.parse(pendingRows[0]!.payloadJson)).toMatchObject({ title: 'Existing' });
  });

  it('polls new UIDs into the outbox, exposes logs and resets cursors', async () => {
    const { app, cookie, folders, runtime } = await createHarness();
    const createdRes = await app.request('/api/accounts', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify(accountPayload),
    });
    const accountId = ((await createdRes.json()) as { account: { id: string } }).account.id;

    const firstPoll = await app.request(`/api/accounts/${accountId}/poll`, {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({}),
    });
    expect(firstPoll.status).toBe(200);
    expect(
      ((await firstPoll.json()) as { result: { emittedCount: number } }).result.emittedCount,
    ).toBe(0);

    const fresh = mailSource(2, 'Fresh mail', 'new body');
    folders.get('INBOX')?.messages.push(fresh);
    const secondPoll = await app.request(`/api/accounts/${accountId}/poll`, {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({}),
    });
    expect(secondPoll.status).toBe(200);
    expect(
      ((await secondPoll.json()) as { result: { emittedCount: number } }).result.emittedCount,
    ).toBe(1);

    const outboxRows = runtime.db.db.select().from(pushOutbox).all();
    expect(outboxRows).toHaveLength(1);
    expect(JSON.parse(outboxRows[0]!.payloadJson)).toMatchObject({ title: 'Fresh mail' });
    const digest = createHash('sha256').update(fresh.source).digest('hex');
    expect(outboxRows[0]?.idempotencyKey).toBe(`mail:${accountId}:source:${digest}`);

    const cursorsRes = await app.request(`/api/accounts/${accountId}/cursors`, {
      headers: { cookie },
    });
    const cursors = (await cursorsRes.json()) as {
      cursors: { folder: string; lastUid: number; uidValidity: number }[];
    };
    expect(cursors.cursors).toHaveLength(1);
    expect(cursors.cursors[0]?.folder).toBe('INBOX');
    expect(cursors.cursors[0]?.lastUid).toBe(2);
    expect(cursors.cursors[0]?.uidValidity).toBe(100);

    expect((await app.request('/api/overview', { headers: { cookie } })).status).toBe(404);

    const logsRes = await app.request(`/api/poll-logs?accountId=${accountId}`, {
      headers: { cookie },
    });
    const logs = (await logsRes.json()) as {
      logs: { id: string; status: string }[];
      total: number;
      limit: number;
      offset: number;
    };
    expect(logs.logs.length).toBeGreaterThanOrEqual(2);
    expect(logs.total).toBe(logs.logs.length);
    expect(logs.limit).toBe(50);
    expect(logs.offset).toBe(0);
    expect(logs.logs.map((log) => log.status)).toContain('success');
    expect(logs.logs.map((log) => log.status)).toContain('baseline');

    const firstPageRes = await app.request(
      `/api/poll-logs?accountId=${accountId}&limit=1&offset=0`,
      { headers: { cookie } },
    );
    const firstPage = (await firstPageRes.json()) as {
      logs: { id: string }[];
      total: number;
      limit: number;
      offset: number;
    };
    expect(firstPage.logs).toHaveLength(1);
    expect(firstPage.total).toBe(logs.total);
    expect(firstPage.limit).toBe(1);
    expect(firstPage.offset).toBe(0);

    const secondPageRes = await app.request(
      `/api/poll-logs?accountId=${accountId}&limit=1&offset=1`,
      { headers: { cookie } },
    );
    const secondPage = (await secondPageRes.json()) as {
      logs: { id: string }[];
      total: number;
      offset: number;
    };
    expect(secondPage.logs).toHaveLength(1);
    expect(secondPage.total).toBe(logs.total);
    expect(secondPage.offset).toBe(1);
    expect(secondPage.logs[0]?.id).not.toBe(firstPage.logs[0]?.id);

    const boundedRes = await app.request(`/api/poll-logs?accountId=${accountId}&offset=100001`, {
      headers: { cookie },
    });
    expect(boundedRes.status).toBe(400);

    const successLog = logs.logs.find((log) => log.status === 'success');
    expect(successLog).toBeTruthy();
    const logId = successLog?.id;
    if (!logId) throw new Error('Expected poll log id');
    const detailRes = await app.request(`/api/poll-logs/${logId}`, {
      headers: { cookie },
    });
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as {
      log: { id: string; trigger: string | null; connectMs: number | null };
      messages: Array<{ uid: number; eventId: string; outboxId: string | null }>;
    };
    expect(detailBody.log.id).toBe(logId);
    expect(detailBody.log.trigger).toBeTruthy();
    expect(detailBody.log.connectMs).not.toBeNull();
    expect(detailBody.messages.length).toBeGreaterThan(0);

    const outboxId = detailBody.messages[0]?.outboxId;
    expect(outboxId).toBeTruthy();
    if (!outboxId) throw new Error('Expected outbox id');
    const outboxDetailRes = await app.request(`/api/outbox/${outboxId}`, {
      headers: { cookie },
    });
    expect(outboxDetailRes.status).toBe(200);
    const outboxDetail = (await outboxDetailRes.json()) as {
      detail: {
        entry: { id: string; pollLogId: string | null; mailSync?: { syncDurationMs: number } };
        event: { title: string; content: string; folder: string | null; uid: number | null };
      };
    };
    expect(outboxDetail.detail.entry.id).toBe(outboxId);
    expect(outboxDetail.detail.entry.pollLogId).toBe(detailBody.log.id);
    expect(outboxDetail.detail.entry.mailSync?.syncDurationMs).toBeGreaterThanOrEqual(0);
    expect(outboxDetail.detail.event.title).toBe('Fresh mail');
    expect(outboxDetail.detail.event.content).toBe('new body');
    expect(outboxDetail.detail.event.folder).toBe('INBOX');
    expect(outboxDetail.detail.event.uid).toBe(2);

    const resetRes = await app.request(`/api/accounts/${accountId}/cursors/reset`, {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ folder: 'INBOX' }),
    });
    expect(resetRes.status).toBe(200);
    expect(((await resetRes.json()) as { deletedCount: number }).deletedCount).toBe(1);
    const afterReset = await app.request(`/api/accounts/${accountId}/cursors`, {
      headers: { cookie },
    });
    expect(((await afterReset.json()) as { cursors: unknown[] }).cursors).toHaveLength(0);
  });

  it('exposes only the proxy setting and drops Hub pairing settings and connectivity probes', async () => {
    const { app, cookie } = await createHarness();

    const initial = await app.request('/api/settings', { headers: { cookie } });
    expect(initial.status).toBe(200);
    const initialBody = (await initial.json()) as { settings: Record<string, unknown> };
    expect(initialBody.settings).toEqual({
      proxyUrl: null,
    });

    const legacyPatch = await app.request('/api/settings', {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ proxyUrl: 'http://127.0.0.1:7890' }),
    });
    expect(legacyPatch.status).toBe(404);

    const testRes = await app.request('/api/settings/test', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({}),
    });
    expect(testRes.status).toBe(404);
  });

  it('persists global and per-account proxies and applies them to probes and polling', async () => {
    const seen: Array<string | null> = [];
    const { runtime, app, cookie } = await createHarness({
      onConnect: (config) => {
        seen.push(config.proxyUrl);
      },
    });

    const initialSettings = await app.request('/api/settings', { headers: { cookie } });
    expect(initialSettings.status).toBe(200);
    const initialBody = (await initialSettings.json()) as {
      settings: { proxyUrl: string | null };
    };
    expect(initialBody.settings.proxyUrl).toBeNull();

    // The global proxy is written through the single Hub source; mail settings stays read-only.
    writeGlobalProxyUrl(runtime.db.client, ' http://127.0.0.1:7890 ');
    const settingsRes = await app.request('/api/settings', { headers: { cookie } });
    expect(settingsRes.status).toBe(200);
    const settingsBody = (await settingsRes.json()) as {
      settings: { proxyUrl: string | null };
    };
    expect(settingsBody.settings.proxyUrl).toBe('http://127.0.0.1:7890');

    const createdRes = await app.request('/api/accounts', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify(accountPayload),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as {
      account: { id: string; proxyMode: string; proxyUrl: string | null };
    };
    expect(created.account).toMatchObject({ proxyMode: 'inherit', proxyUrl: null });
    const accountId = created.account.id;

    const invalidAccount = await app.request('/api/accounts', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        ...accountPayload,
        proxyMode: 'custom',
        proxyUrl: 'socks5://127.0.0.1:1080',
      }),
    });
    expect(invalidAccount.status).toBe(400);

    const inferredRes = await app.request('/api/accounts', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        ...accountPayload,
        emailAddress: 'proxy@example.com',
        proxyUrl: 'http://10.0.0.3:8080',
      }),
    });
    expect(inferredRes.status).toBe(201);
    const inferred = (await inferredRes.json()) as {
      account: { proxyMode: string; proxyUrl: string | null };
    };
    expect(inferred.account).toMatchObject({
      proxyMode: 'custom',
      proxyUrl: 'http://10.0.0.3:8080',
    });

    const inheritedProbe = await app.request('/api/accounts/probe', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        imapHost: 'imap.example.com',
        imapPort: 993,
        imapSecure: true,
        username: 'me@example.com',
        password: 'mail-secret',
      }),
    });
    expect(inheritedProbe.status).toBe(200);
    expect(seen[seen.length - 1]).toBe('http://127.0.0.1:7890');

    const directProbe = await app.request(`/api/accounts/${accountId}/probe`, {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ proxyMode: 'direct' }),
    });
    expect(directProbe.status).toBe(200);
    expect(seen[seen.length - 1]).toBeNull();

    const missingCustomUrl = await app.request(`/api/accounts/${accountId}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ proxyMode: 'custom' }),
    });
    expect(missingCustomUrl.status).toBe(400);

    const customPatch = await app.request(`/api/accounts/${accountId}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ proxyMode: 'custom', proxyUrl: 'http://10.0.0.2:8080' }),
    });
    expect(customPatch.status).toBe(200);
    const customAccount = (await customPatch.json()) as {
      account: { proxyMode: string; proxyUrl: string | null };
    };
    expect(customAccount.account).toMatchObject({
      proxyMode: 'custom',
      proxyUrl: 'http://10.0.0.2:8080',
    });

    const customProbe = await app.request(`/api/accounts/${accountId}/probe`, {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({}),
    });
    expect(customProbe.status).toBe(200);
    expect(seen[seen.length - 1]).toBe('http://10.0.0.2:8080');

    const customPoll = await app.request(`/api/accounts/${accountId}/poll`, {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({}),
    });
    expect(customPoll.status).toBe(200);
    expect(seen[seen.length - 1]).toBe('http://10.0.0.2:8080');

    const directPatch = await app.request(`/api/accounts/${accountId}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ proxyMode: 'direct' }),
    });
    expect(directPatch.status).toBe(200);
    const directAccount = (await directPatch.json()) as {
      account: { proxyMode: string; proxyUrl: string | null };
    };
    expect(directAccount.account).toMatchObject({ proxyMode: 'direct', proxyUrl: null });

    const directPoll = await app.request(`/api/accounts/${accountId}/poll`, {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({}),
    });
    expect(directPoll.status).toBe(200);
    expect(seen[seen.length - 1]).toBeNull();

    writeGlobalProxyUrl(runtime.db.client, null);
    const clearedSettings = await app.request('/api/settings', { headers: { cookie } });
    expect(clearedSettings.status).toBe(200);
    const clearedBody = (await clearedSettings.json()) as {
      settings: { proxyUrl: string | null };
    };
    expect(clearedBody.settings.proxyUrl).toBeNull();
  });

  it('replays a single IMAP message via POST /api/replay and maps missing/mismatched errors', async () => {
    const folders = new Map<string, FakeFolder>([
      [
        'INBOX',
        {
          uidValidity: 77,
          messages: [mailSource(5, 'Order paid', 'Order #42 confirmed')],
        },
      ],
    ]);
    const notifiedOutboxIds: string[][] = [];
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      imapFactory: createFakeFactory(folders),
      onOutboxChange: (ids) => notifiedOutboxIds.push(ids),
    });
    runtimes.push(runtime);
    const app = createTestApp(runtime);
    const cookie = await loginAsAdmin(app);

    const createRes = await app.request('/api/accounts', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify(accountPayload),
    });
    expect(createRes.status).toBe(201);
    const { account } = (await createRes.json()) as { account: { id: string } };

    const replayRes = await app.request('/api/replay', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        accountId: account.id,
        folder: 'INBOX',
        uid: 5,
        uidValidity: 77,
        sourceEventId: 'evt-original-1',
      }),
    });
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as {
      ok: true;
      eventId: string;
      entry: {
        id: string;
        eventId: string;
        status: string;
        title?: string;
        imapRef?: { accountId: string; folder: string; uid: number; uidValidity?: number };
      };
    };
    expect(replayBody.ok).toBe(true);
    expect(replayBody.entry.eventId).toBe(replayBody.eventId);
    expect(replayBody.entry.status).toBe('pending');
    expect(replayBody.entry.title).toBe('Order paid');
    expect(replayBody.entry.imapRef).toEqual({
      accountId: account.id,
      folder: 'INBOX',
      uid: 5,
      uidValidity: 77,
    });
    expect(notifiedOutboxIds).toContainEqual([replayBody.entry.id]);

    const missingUid = await app.request('/api/replay', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ accountId: account.id, folder: 'INBOX', uid: 999, uidValidity: 77 }),
    });
    expect(missingUid.status).toBe(404);
    expect(await missingUid.json()).toMatchObject({ ok: false, code: 'message_not_found' });

    const mismatch = await app.request('/api/replay', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ accountId: account.id, folder: 'INBOX', uid: 5, uidValidity: 12 }),
    });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({ ok: false, code: 'uidvalidity_mismatch' });

    const invalid = await app.request('/api/replay', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ accountId: account.id, folder: 'INBOX', uid: 0 }),
    });
    expect(invalid.status).toBe(400);
  });
});
