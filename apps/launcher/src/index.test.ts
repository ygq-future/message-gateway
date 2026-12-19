import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadRuntimeSecrets } from '@mg/shared';
import { deliveryJobs } from '@mg/chat-gateway';
import { pushOutbox } from '@mg/mail-collector';
import { parseLauncherArgs, startDevBackend, type DevBackendHandle } from './index';

const handles: DevBackendHandle[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (handles.length > 0) {
    const handle = handles.pop();
    if (handle) await handle.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('launcher CLI argument parser', () => {
  it('parses version flags without deployment modes', () => {
    expect(parseLauncherArgs([])).toEqual({ showVersion: false });
    expect(parseLauncherArgs(['--local', '--version'])).toEqual({ showVersion: true });
    expect(parseLauncherArgs(['-v'])).toEqual({ showVersion: true });
  });
});

describe('single-process application composition', () => {
  it('pages mail and fan-out deliveries together behind the console login', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'mg-message-history-'));
    tempDirs.push(dataDir);
    const backend = await startDevBackend({
      secrets: loadRuntimeSecrets({ localMode: true, dataDir, env: {} }),
      publicPort: 0,
      adminPort: 0,
      disableWorkers: true,
    });
    handles.push(backend);
    const url = 'http://admin.test/api/message-deliveries';
    expect((await backend.fetch(new Request(url))).status).toBe(401);
    const setup = await backend.fetch(
      new Request('http://admin.test/api/auth/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: crypto.randomUUID() }),
      }),
    );
    expect(setup.status).toBe(200);
    const cookie = setup.headers.get('set-cookie')?.split(';')[0] ?? '';
    const request = (query: string) =>
      backend.fetch(new Request(url + query, { headers: { cookie } }));
    const list = async (query = '') => {
      const result = await request(query);
      expect(result.status).toBe(200);
      const payload: unknown = await result.json();
      return payload;
    };
    expect(await list()).toMatchObject({ items: [], total: 0, summary: { all: 0, deadLetter: 0 } });
    for (const query of ['?limit=0', '?offset=-1', '?status=unknown', '?mailStatus=retrying']) {
      expect((await request(query)).status).toBe(400);
    }
    const createdAt = '2026-01-01T00:00:00.000Z';
    const latest = '2026-01-02T00:00:00.000Z';
    for (const id of ['mail', 'waiting']) {
      backend.mailRuntime.db.db
        .insert(pushOutbox)
        .values({
          id,
          eventId: id,
          idempotencyKey: id,
          sourceKey: 'mail-collector',
          payloadJson: '{}',
          status: id === 'mail' ? 'delivered' : 'pending',
          createdAt,
          updatedAt: createdAt,
          nextAttemptAt: 0,
        })
        .run();
    }
    const addJob = (id: string, eventId: string | null, status: string, channelAlias: string) => {
      backend.chatRuntime.db.db
        .insert(deliveryJobs)
        .values({
          id,
          eventId,
          dispatchId: eventId ?? id,
          bindingId: id,
          channelAlias,
          channelAliasId: channelAlias,
          providerAccountId: 'provider',
          providerType: 'telegram',
          targetType: 'chat',
          targetId: id,
          status,
          content: 'Test',
          nextAttemptAt: 0,
          createdAt: eventId === 'mail' ? latest : createdAt,
          updatedAt: latest,
        })
        .run();
    };
    addJob('one', 'mail', 'delivered', 'desk');
    addJob('two', 'mail', 'dead_letter', 'phone');
    addJob('three', 'mail', 'dead_letter', 'desk');
    addJob('four', 'webhook', 'retrying', 'desk');
    addJob('five', null, 'pending', 'desk');
    addJob('six', null, 'pending', 'desk');
    expect(await list('?limit=1')).toMatchObject({
      total: 5,
      summary: { all: 5, deadLetter: 1, delivered: 1, retrying: 1, pending: 2 },
      items: [
        {
          eventId: 'mail',
          mail: { id: 'mail' },
          deliveries: [{ id: 'two' }, { id: 'three' }, { id: 'one' }],
        },
      ],
    });
    expect(await list('?limit=1&offset=1')).toMatchObject({
      items: [{ eventId: 'webhook', mail: null }],
    });
    expect(await list('?status=dead_letter&channelAlias=desk')).toMatchObject({
      total: 1,
      items: [{ mail: { id: 'mail' }, deliveries: [{ id: 'three' }, { id: 'one' }] }],
    });
    expect(await list('?mailStatus=pending')).toMatchObject({
      total: 1,
      items: [{ mail: { id: 'waiting', retryable: true }, deliveries: [] }],
    });
    expect(await list('?mailStatus=pending&channelAlias=desk')).toMatchObject({
      total: 0,
      items: [],
    });
    expect(await list('?offset=10')).toMatchObject({ total: 5, items: [] });
  });

  it('serves the single admin app with one login and keeps /internal off both listeners', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'mg-launcher-test-'));
    tempDirs.push(dataDir);
    const secrets = loadRuntimeSecrets({ localMode: true, dataDir, env: {} });
    const backend = await startDevBackend({
      secrets,
      publicPort: 0,
      adminPort: 0,
      distRoot: ':memory:',
      disableWorkers: true,
      providerFetch: (url) =>
        Promise.resolve(
          Response.json({
            ok: true,
            result: String(url).includes('/getMe') ? { id: 1, first_name: 'Bot' } : [],
          }),
        ),
    });
    handles.push(backend);

    const adminHealth = await backend.fetch(new Request('http://admin.test/api/health'));
    expect(adminHealth.status).toBe(200);
    expect(((await adminHealth.json()) as { service: string }).service).toBe('webhook-hub');

    const setupRes = await backend.fetch(
      new Request('http://admin.test/api/auth/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'correct-horse-battery' }),
      }),
    );
    expect(setupRes.status).toBe(200);
    const cookie = (setupRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).toContain('mg_session_webhook-hub=');

    const authStatus = await backend.fetch(new Request('http://admin.test/api/auth/status'));
    expect(authStatus.status).toBe(200);

    expect((await backend.fetch(new Request('http://admin.test/api/sources'))).status).toBe(401);
    for (const route of ['/api/chat/providers', '/api/mail/accounts']) {
      expect((await backend.fetch(new Request('http://admin.test' + route))).status).toBe(401);
    }
    const mailAccounts = await backend.fetch(
      new Request('http://admin.test/api/mail/accounts', { headers: { cookie } }),
    );
    expect(mailAccounts.status).toBe(200);
    const chatProviders = await backend.fetch(
      new Request('http://admin.test/api/chat/providers', { headers: { cookie } }),
    );
    expect(chatProviders.status).toBe(200);
    expect(
      (await backend.fetch(new Request('http://admin.test/internal/v1/events', { method: 'POST' })))
        .status,
    ).toBe(404);
    expect(
      (
        await backend.fetch(
          new Request('http://admin.test/api/mail/internal/v1/mailboxes', {
            headers: { cookie },
          }),
        )
      ).status,
    ).toBe(404);

    const post = (route: string, data: unknown) =>
      backend.fetch(
        new Request('http://admin.test/api/' + route, {
          method: 'POST',
          headers: { cookie, 'content-type': 'application/json' },
          body: JSON.stringify(data),
        }),
      );
    const provider = await post('gateway/providers', {
      name: 'Personal',
      providerType: 'telegram',
      enabled: true,
      config: {},
      secret: { botToken: '123:TOKEN' },
    });
    expect(provider.status).toBe(201);
    const { account } = (await provider.json()) as { account: { id: string } };
    const bind = await post('gateway/binding-sessions', { providerAccountId: account.id });
    expect(bind.status).toBe(201);
    const { session } = (await bind.json()) as {
      session: { command: string; remainingSeconds: number; expiresAt: number };
    };
    expect(session.command).toMatch(/^BIND \S+$/);
    expect(session.remainingSeconds).toBeGreaterThan(0);
    expect(session.expiresAt).toBeGreaterThan(Date.now());
    const created = await post('destinations', {
      providerAccountId: account.id,
      targetType: 'chat',
      targetId: '10001',
      chatKind: 'private',
      displayName: 'Personal',
    });
    expect(created.status).toBe(201);
    const { destination } = (await created.json()) as { destination: { id: string } };
    const removed = await backend.fetch(
      new Request(`http://admin.test/api/destinations/${destination.id}`, {
        method: 'DELETE',
        headers: { cookie },
      }),
    );
    expect(removed.ok).toBe(true);
    const remaining = await backend.fetch(
      new Request('http://admin.test/api/destinations', { headers: { cookie } }),
    );
    expect(await remaining.json()).toMatchObject({ destinations: [] });
    const publicHealth = await fetch(`http://127.0.0.1:${backend.publicServer.port ?? 0}/health`);
    expect(publicHealth.status).toBe(200);
    const publicInternal = await fetch(
      `http://127.0.0.1:${backend.publicServer.port ?? 0}/internal/v1/events`,
      { method: 'POST' },
    );
    expect(publicInternal.status).toBe(404);
  });
});
