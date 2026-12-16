import { afterEach, describe, expect, it } from 'bun:test';
import { loadRuntimeSecrets } from '@mg/shared';
import { z } from 'zod';
import { createChatGatewayApp } from '../index';
import type { FetchLike, FetchWithProxyInit } from '../providers';
import { createChatGatewayRuntime, type ChatGatewayRuntime } from '../runtime';

const TEST_ENV = {
  ADMIN_PASSWORD: 'admin-password-proxy',
  SESSION_SECRET: 's'.repeat(64),
  ENCRYPT_KEY: 'e'.repeat(64),
  INTERNAL_API_TOKEN: 'i'.repeat(64),
};

const accountSchema = z.object({
  ok: z.literal(true),
  account: z.object({
    id: z.string(),
    proxyMode: z.string(),
    proxyUrl: z.string().nullable(),
  }),
});

const runtimes: ChatGatewayRuntime[] = [];

afterEach(async () => {
  while (runtimes.length > 0) {
    const runtime = runtimes.pop();
    if (runtime) await runtime.close();
  }
});

interface ProxyCall {
  url: string;
  proxy: string | undefined;
}

async function createHarness() {
  const calls: ProxyCall[] = [];
  const fetchMock: FetchLike = (input, init?: FetchWithProxyInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({ url, proxy: init?.proxy });
    if (url.includes('/getMe')) {
      return Promise.resolve(Response.json({ ok: true, result: { id: 1, first_name: 'Bot' } }));
    }
    if (url.includes('/sendMessage')) {
      return Promise.resolve(Response.json({ ok: true, result: { message_id: 1 } }));
    }
    if (url.includes('/getUpdates')) {
      return Promise.resolve(Response.json({ ok: true, result: [] }));
    }
    return Promise.resolve(Response.json({ ok: true, result: {} }));
  };

  const secrets = loadRuntimeSecrets({
    localMode: false,
    env: TEST_ENV,
    dataDir: '/tmp/mg-chat-gateway-proxy-test',
  });
  const runtime = createChatGatewayRuntime({
    dbPath: ':memory:',
    secrets,
    fetch: fetchMock,
    startWorker: false,
    autoKickWorker: false,
    telegramPollTimeoutSec: 0,
    telegramPollIntervalMs: 10,
  });
  runtimes.push(runtime);
  const app = createChatGatewayApp(runtime);

  const login = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: TEST_ENV.ADMIN_PASSWORD }),
  });
  expect(login.status).toBe(200);
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const headers = { Cookie: cookie, 'Content-Type': 'application/json' };

  const createAccount = async (payload: Record<string, unknown>) => {
    const res = await app.request('/api/providers', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    return { res, body: res.status === 201 ? accountSchema.parse(await res.json()) : null };
  };

  const patchSettings = async (body: Record<string, unknown>) => {
    const res = await app.request('/api/settings', {
      method: 'PATCH',
      headers,
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
  };

  const testPush = async (accountId: string) => {
    const res = await app.request(`/api/providers/${accountId}/test-push`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ targetType: 'chat', targetId: '555' }),
    });
    return res;
  };

  return {
    runtime,
    app,
    headers,
    calls,
    createAccount,
    patchSettings,
    testPush,
  };
}

describe('per-account provider proxy modes', () => {
  it('requires a URL for custom accounts, defaults to inherit, and rejects unusable URLs', async () => {
    const harness = await createHarness();

    const missingUrl = await harness.createAccount({
      providerType: 'telegram',
      name: 'Custom Without URL',
      secret: { botToken: '123:TOKEN' },
      proxyMode: 'custom',
    });
    expect(missingUrl.res.status).toBe(400);

    const invalidUrl = await harness.createAccount({
      providerType: 'telegram',
      name: 'Custom With Bad URL',
      secret: { botToken: '123:TOKEN' },
      proxyMode: 'custom',
      proxyUrl: 'socks5://127.0.0.1:1080',
    });
    expect(invalidUrl.res.status).toBe(400);

    const inherit = await harness.createAccount({
      providerType: 'telegram',
      name: 'Inherit Account',
      secret: { botToken: '123:TOKEN' },
    });
    expect(inherit.body?.account).toMatchObject({ proxyMode: 'inherit', proxyUrl: null });

    const direct = await harness.createAccount({
      providerType: 'telegram',
      name: 'Direct Account',
      secret: { botToken: '123:TOKEN' },
      proxyMode: 'direct',
    });
    expect(direct.body?.account).toMatchObject({ proxyMode: 'direct', proxyUrl: null });

    const custom = await harness.createAccount({
      providerType: 'telegram',
      name: 'Custom Account',
      secret: { botToken: '123:TOKEN' },
      proxyMode: 'custom',
      proxyUrl: ' http://10.0.0.2:8080 ',
    });
    expect(custom.body?.account).toMatchObject({
      proxyMode: 'custom',
      proxyUrl: 'http://10.0.0.2:8080',
    });

    const inferred = await harness.createAccount({
      providerType: 'telegram',
      name: 'Inferred Custom',
      secret: { botToken: '123:TOKEN' },
      proxyUrl: 'http://10.0.0.3:8080',
    });
    expect(inferred.body?.account).toMatchObject({
      proxyMode: 'custom',
      proxyUrl: 'http://10.0.0.3:8080',
    });
  });

  it('applies inherit, direct and custom modes to probes, test pushes, binding sessions and deliveries', async () => {
    const harness = await createHarness();
    await harness.patchSettings({ defaultProxyUrl: 'http://global:8080' });

    const inherit = await harness.createAccount({
      providerType: 'telegram',
      name: 'Inherit TG',
      secret: { botToken: '111:INHERIT' },
    });
    const direct = await harness.createAccount({
      providerType: 'telegram',
      name: 'Direct TG',
      secret: { botToken: '222:DIRECT' },
      proxyMode: 'direct',
    });
    const custom = await harness.createAccount({
      providerType: 'telegram',
      name: 'Custom TG',
      secret: { botToken: '333:CUSTOM' },
      proxyMode: 'custom',
      proxyUrl: 'http://10.0.0.4:8080',
    });

    const inheritId = inherit.body?.account.id ?? '';
    const directId = direct.body?.account.id ?? '';
    const customId = custom.body?.account.id ?? '';

    // Credential verification honours each stored mode.
    for (const [accountId, expected] of [
      [inheritId, 'http://global:8080'],
      [directId, undefined],
      [customId, 'http://10.0.0.4:8080'],
    ] as const) {
      const res = await harness.app.request(`/api/providers/${accountId}/verify`, {
        method: 'POST',
        headers: harness.headers,
        body: '{}',
      });
      expect(res.status).toBe(200);
      expect(harness.calls[harness.calls.length - 1]?.url ?? '').toContain('/getMe');
      expect(harness.calls[harness.calls.length - 1]?.proxy).toBe(expected);
    }

    // Draft verification with unsaved overrides follows the requested mode.
    const draftDirect = await harness.app.request('/api/providers/verify', {
      method: 'POST',
      headers: harness.headers,
      body: JSON.stringify({
        providerType: 'telegram',
        config: {},
        secret: { botToken: '444:DRAFT' },
        proxyMode: 'direct',
      }),
    });
    expect(draftDirect.status).toBe(200);
    expect(harness.calls[harness.calls.length - 1]?.proxy).toBeUndefined();

    const draftCustomMissingUrl = await harness.app.request('/api/providers/verify', {
      method: 'POST',
      headers: harness.headers,
      body: JSON.stringify({
        providerType: 'telegram',
        config: {},
        secret: { botToken: '444:DRAFT' },
        proxyMode: 'custom',
      }),
    });
    expect(draftCustomMissingUrl.status).toBe(400);

    // Test pushes honour the account mode.
    for (const [accountId, expected] of [
      [inheritId, 'http://global:8080'],
      [directId, undefined],
      [customId, 'http://10.0.0.4:8080'],
    ] as const) {
      const res = await harness.testPush(accountId);
      expect(res.status).toBe(200);
      expect(harness.calls[harness.calls.length - 1]?.url ?? '').toContain('/sendMessage');
      expect(harness.calls[harness.calls.length - 1]?.proxy).toBe(expected);
    }

    // Temporary binding sessions honour the account mode.
    for (const [accountId, expected] of [
      [inheritId, 'http://global:8080'],
      [directId, undefined],
      [customId, 'http://10.0.0.4:8080'],
    ] as const) {
      const res = await harness.app.request('/api/binding-sessions', {
        method: 'POST',
        headers: harness.headers,
        body: JSON.stringify({ providerAccountId: accountId }),
      });
      expect(res.status).toBe(201);
      expect(harness.calls[harness.calls.length - 1]?.url ?? '').toContain('/getUpdates');
      expect(harness.calls[harness.calls.length - 1]?.proxy).toBe(expected);
      const session = z.object({ session: z.object({ id: z.string() }) }).parse(await res.json());
      await harness.app.request(`/api/binding-sessions/${session.session.id}`, {
        method: 'DELETE',
        headers: harness.headers,
      });
    }

    // Deliveries resolve the same way through the worker.
    const channelRes = await harness.app.request('/api/channels', {
      method: 'POST',
      headers: harness.headers,
      body: JSON.stringify({ alias: 'proxy_alerts', displayName: 'Proxy Alerts' }),
    });
    const channelId = z
      .object({ channel: z.object({ id: z.string() }) })
      .parse(await channelRes.json()).channel.id;
    for (const accountId of [inheritId, directId, customId]) {
      await harness.app.request(`/api/channels/${channelId}/bindings`, {
        method: 'POST',
        headers: harness.headers,
        body: JSON.stringify({
          providerAccountId: accountId,
          targetType: 'chat',
          targetId: `tg-${accountId}`,
        }),
      });
    }

    const dispatchRes = await harness.app.request('/internal/v1/dispatch', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_ENV.INTERNAL_API_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        dispatchId: 'disp-proxy-modes',
        channelAlias: 'proxy_alerts',
        content: 'proxy routing check',
        format: 'text',
      }),
    });
    expect(dispatchRes.status).toBe(202);
    harness.calls.length = 0;
    expect(await harness.runtime.worker.processOnce()).toBe(3);
    const proxies = harness.calls
      .filter((call) => call.url.includes('/sendMessage'))
      .map((call) => call.proxy)
      .sort();
    expect(proxies).toEqual([undefined, 'http://10.0.0.4:8080', 'http://global:8080'].sort());
  });

  it('clears a stored URL when switching away from custom and refuses custom without one', async () => {
    const harness = await createHarness();
    const created = await harness.createAccount({
      providerType: 'telegram',
      name: 'Toggle TG',
      secret: { botToken: '555:TOGGLE' },
      proxyMode: 'custom',
      proxyUrl: 'http://10.0.0.5:8080',
    });
    const accountId = created.body?.account.id ?? '';

    const missingCustomUrl = await harness.app.request(`/api/providers/${accountId}`, {
      method: 'PATCH',
      headers: harness.headers,
      body: JSON.stringify({ proxyMode: 'custom', proxyUrl: '' }),
    });
    expect(missingCustomUrl.status).toBe(400);

    const toInherit = await harness.app.request(`/api/providers/${accountId}`, {
      method: 'PATCH',
      headers: harness.headers,
      body: JSON.stringify({ proxyMode: 'inherit' }),
    });
    expect(toInherit.status).toBe(200);
    expect(accountSchema.parse(await toInherit.json()).account).toMatchObject({
      proxyMode: 'inherit',
      proxyUrl: null,
    });

    const toCustom = await harness.app.request(`/api/providers/${accountId}`, {
      method: 'PATCH',
      headers: harness.headers,
      body: JSON.stringify({ proxyUrl: 'http://10.0.0.6:8080' }),
    });
    expect(toCustom.status).toBe(200);
    expect(accountSchema.parse(await toCustom.json()).account).toMatchObject({
      proxyMode: 'custom',
      proxyUrl: 'http://10.0.0.6:8080',
    });

    const toDirect = await harness.app.request(`/api/providers/${accountId}`, {
      method: 'PATCH',
      headers: harness.headers,
      body: JSON.stringify({ proxyMode: 'direct' }),
    });
    expect(toDirect.status).toBe(200);
    expect(accountSchema.parse(await toDirect.json()).account).toMatchObject({
      proxyMode: 'direct',
      proxyUrl: null,
    });

    // A legacy custom row holding an unusable URL fails closed instead of silently connecting direct.
    await harness.patchSettings({ defaultProxyUrl: 'http://global:8080' });
    const backToCustom = await harness.app.request(`/api/providers/${accountId}`, {
      method: 'PATCH',
      headers: harness.headers,
      body: JSON.stringify({ proxyMode: 'custom', proxyUrl: 'http://10.0.0.7:8080' }),
    });
    expect(backToCustom.status).toBe(200);
    harness.runtime.db.client
      .query('UPDATE provider_accounts SET proxy_url = ? WHERE id = ?')
      .run('socks5://127.0.0.1:1080', accountId);
    const res = await harness.testPush(accountId);
    expect(res.status).toBe(400);
  });
});
