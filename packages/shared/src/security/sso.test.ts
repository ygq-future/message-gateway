import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { loadRuntimeSecrets } from '../runtime/bootstrap';
import { FederationDirectory, registerPeerRoutesWithDirectory } from '../federation';
import { registerConsoleAuth } from './sso';

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const mail = 'mail-collector';
const hub = 'webhook-hub';
const chat = 'chat-gateway';
const post = (body: object, cookie = '') => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify(body),
});
function sessionClaims(cookie: string) {
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const payload = token.split('.')[0] ?? '';
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
    sub: string;
    iat: number;
    exp: number;
  };
}
type ConsoleId = typeof mail | typeof hub | typeof chat;
function cluster(chain = false, broker: ConsoleId = hub) {
  const root = mkdtempSync(join(tmpdir(), 'mg-sso-'));
  roots.push(root);
  let now = Date.now();
  const apps = new Map<string, Hono>();
  const sent: RequestInit[] = [];
  const directory = new Map(
    [mail, hub, chat].map((id) => [
      id,
      { url: `https://${id}.example`, adminUrl: `https://${id}.example`, ssoKey: 's'.repeat(64) },
    ]),
  );
  for (const id of [mail, hub, chat] as const) {
    const app = new Hono();
    const provider = loadRuntimeSecrets({
      dataDir: join(root, id),
      localMode: false,
      env: {
        ADMIN_PASSWORD: 'test-login',
        SESSION_SECRET: 'k'.repeat(64),
        ENCRYPT_KEY: 'a'.repeat(64),
        INTERNAL_API_TOKEN: 'b'.repeat(64),
      },
    });
    const auth = registerConsoleAuth(app, {
      id,
      provider,
      now: () => now,
      getPeer: (key) => (chain && id !== broker && key !== broker ? undefined : directory.get(key)),
      request: async (url, init) => {
        sent.push(init);
        const peer = apps.get(new URL(url).hostname.split('.')[0] ?? '');
        if (!peer) throw new Error('Disconnected');
        return peer.request(url, init);
      },
    });
    app.get('/api/private', auth, (c) => c.text(id));
    apps.set(id, app);
  }
  async function call(id: string, path: string, init?: RequestInit) {
    const app = apps.get(id);
    if (!app) throw new Error('Unknown app');
    return app.request(`https://${id}.example${path}`, init);
  }
  async function login(consoleId: ConsoleId = mail) {
    const response = await call(consoleId, '/api/auth/login', post({ password: 'test-login' }));
    expect(response.status).toBe(200);
    return response.headers.get('set-cookie')?.split(';')[0] ?? '';
  }
  async function grant(from: string, target: string, cookie: string) {
    const res = await call(from, '/api/sso/start', post({ target, path: '/settings' }, cookie));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; code: string };
    expect(body.url).toBe(`https://${target}.example/api/sso/finish`);
    return () =>
      call(target, '/api/sso/finish', {
        method: 'POST',
        body: new URLSearchParams({ code: body.code }),
      });
  }
  return {
    login,
    call,
    grant,
    directory,
    apps,
    sent,
    advance: () => {
      now += 31000;
    },
  };
}

test('internal authorization rejects unsigned, replayed and wrong-recipient requests', async () => {
  const { login, call, grant, sent } = cluster();
  await grant(mail, hub, await login());
  const request = sent[0];
  if (!request) throw new Error('No authorization request received');
  expect((await call(hub, '/internal/v1/sso', { ...request, headers: {} })).status).toBe(403);
  expect((await call(hub, '/internal/v1/sso', request)).status).toBe(409);
  expect((await call(chat, '/internal/v1/sso', request)).status).toBe(403);
});

test('each console accepts a single POST grant, scopes cookies and supports reverse navigation', async () => {
  const { login, grant, call } = cluster();
  let cookie = await login();
  expect(
    (await call(hub, '/api/private', { headers: { cookie: cookie.replace(mail, hub) } })).status,
  ).toBe(401);
  for (const [from, to] of [
    [mail, hub],
    [hub, chat],
    [chat, mail],
  ] as const) {
    const redeem = await grant(from, to, cookie);
    const result = await redeem();
    expect(result.status).toBe(303);
    expect(result.headers.get('location')).toBe('/settings');
    const header = result.headers.get('set-cookie') ?? '';
    expect(header).toContain('HttpOnly');
    expect(header).toContain('Secure');
    cookie = header.split(';')[0] ?? '';
    expect(await (await call(to, '/api/private', { headers: { cookie } })).text()).toBe(to);
    expect((await redeem()).status).toBe(403);
  }
});

test('requires login, restricts destinations and rejects stale grants and unpaired sessions', async () => {
  const { login, call, grant, advance, directory } = cluster();
  expect((await call(mail, '/api/sso/start', post({ target: hub }))).status).toBe(401);
  const cookie = await login();
  expect(
    (await call(mail, '/api/sso/start', post({ target: hub, path: '//outside.example' }, cookie)))
      .status,
  ).toBe(400);
  const expired = await grant(mail, hub, cookie);
  advance();
  expect((await expired()).status).toBe(403);
  const redeem = await grant(mail, hub, cookie);
  const issued = (await redeem()).headers.get('set-cookie')?.split(';')[0] ?? '';
  directory.delete(mail);
  expect((await call(hub, '/api/private', { headers: { cookie: issued } })).status).toBe(401);
  expect(
    await (await call(hub, '/api/auth/status', { headers: { cookie: issued } })).json(),
  ).toMatchObject({ authenticated: false });
});

test('global logout reaches a session opened through the intermediate console', async () => {
  const { login, call, grant } = cluster(true);
  const cookie = await login();
  const middle =
    (await (await grant(mail, hub, cookie))()).headers.get('set-cookie')?.split(';')[0] ?? '';
  const last =
    (await (await grant(hub, chat, middle))()).headers.get('set-cookie')?.split(';')[0] ?? '';
  const check = () => call(chat, '/api/private', { headers: { cookie: last } });
  expect((await check()).status).toBe(200);
  expect(await (await call(mail, '/api/sso/logout', post({}, cookie))).json()).toEqual({
    ok: true,
    unreachable: [],
  });
  expect((await check()).status).toBe(401);
});

test('global logout invalidates live sessions and pending grants and reports unreachable peers', async () => {
  const { login, call, grant, apps } = cluster();
  const cookie = await login();
  const redeem = await grant(mail, hub, cookie);
  const remote = (await redeem()).headers.get('set-cookie')?.split(';')[0] ?? '';
  const pending = await grant(mail, hub, cookie);
  apps.delete(chat);
  const logout = await call(mail, '/api/sso/logout', post({}, cookie));
  expect(await logout.json()).toEqual({ ok: true, unreachable: [chat] });
  expect((await pending()).status).toBe(403);
  expect((await call(mail, '/api/private', { headers: { cookie } })).status).toBe(401);
  expect((await call(hub, '/api/private', { headers: { cookie: remote } })).status).toBe(401);
});

test('navigates through whichever console is the common broker in both directions', async () => {
  const pairs = {
    [hub]: [mail, chat],
    [mail]: [hub, chat],
    [chat]: [mail, hub],
  } as const;
  for (const broker of [hub, mail, chat] as const) {
    const [from, to] = pairs[broker];
    const { login, grant, call } = cluster(true, broker);
    const fromCookie = await login(from);

    const toResponse = await (await grant(from, to, fromCookie))();
    expect(toResponse.status).toBe(303);
    expect(toResponse.headers.get('location')).toBe('/settings');
    const toCookie = toResponse.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(await (await call(to, '/api/private', { headers: { cookie: toCookie } })).text()).toBe(
      to,
    );

    const backResponse = await (await grant(to, from, toCookie))();
    expect(backResponse.status).toBe(303);
    const returnedCookie = backResponse.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(
      await (await call(from, '/api/private', { headers: { cookie: returnedCookie } })).text(),
    ).toBe(from);
  }
});

test('indirect sessions preserve the original login expiry across successive switches', async () => {
  const { login, grant, advance } = cluster(true);
  const sourceCookie = await login();
  const firstResponse = await (await grant(mail, chat, sourceCookie))();
  expect(firstResponse.status).toBe(303);
  const chatCookie = firstResponse.headers.get('set-cookie')?.split(';')[0] ?? '';
  const first = sessionClaims(chatCookie);
  expect(first.exp).toBe(sessionClaims(sourceCookie).exp);

  advance();
  const secondResponse = await (await grant(chat, mail, chatCookie))();
  expect(secondResponse.status).toBe(303);
  const returnedCookie = secondResponse.headers.get('set-cookie')?.split(';')[0] ?? '';
  const second = sessionClaims(returnedCookie);
  expect(second.exp).toBe(first.exp);
});

test('independent consoles can pair by invitation, sign in over HTTP and revoke access', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mg-pair-'));
  roots.push(root);
  const cleanup: Array<() => Promise<void>> = [];
  async function start(id: typeof mail | typeof hub) {
    const app = new Hono();
    const provider = loadRuntimeSecrets({ localMode: true, dataDir: join(root, id), env: {} });
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch });
    const origin = server.url.origin;
    const peers = new FederationDirectory({
      id,
      dataDir: provider.dataDir,
      token: provider.internalApiToken,
      selfUrl: origin,
      env: {},
      syncIntervalMs: 0,
    });
    cleanup.push(async () => {
      peers.dispose();
      await server.stop(true);
    });
    const auth = registerConsoleAuth(app, {
      id,
      provider,
      now: Date.now,
      getPeer: (key) => peers.getPeer(key),
    });
    registerPeerRoutesWithDirectory(app, auth, peers);
    const setup = await fetch(`${origin}/api/auth/setup`, post({ password: crypto.randomUUID() }));
    expect(setup.status).toBe(200);
    const cookie = setup.headers.get('set-cookie')?.split(';')[0] ?? '';
    return {
      origin,
      send: (path: string, body: object) => fetch(`${origin}/api/${path}`, post(body, cookie)),
    };
  }
  try {
    const inviter = await start(mail);
    const receiver = await start(hub);
    const invitation = await inviter.send('federation/invites', {});
    const { invite } = (await invitation.json()) as { invite: { code: string } };
    const paired = await receiver.send('federation/pair', { code: invite.code });
    expect(await paired.json()).toMatchObject({ ok: true, peer: { id: mail } });
    const handoff = await inviter.send('sso/start', { target: hub, path: '/routing' });
    expect(handoff.status).toBe(200);
    const { url, code } = (await handoff.json()) as { url: string; code: string };
    expect(url).toBe(`${receiver.origin}/api/sso/finish`);
    const result = await fetch(url, {
      method: 'POST',
      body: new URLSearchParams({ code }),
      redirect: 'manual',
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    expect(result.status).toBe(303);
    const cookie = result.headers.get('set-cookie')?.split(';')[0] ?? '';
    const directory = () =>
      fetch(`${receiver.origin}/api/federation/directory`, { headers: { cookie } });
    expect((await directory()).status).toBe(200);
    const revoked = await inviter.send(`federation/peers/${hub}/revoke`, {});
    expect(await revoked.json()).toMatchObject({ remoteNotified: true });
    expect((await directory()).status).toBe(401);
  } finally {
    await Promise.all(cleanup.map((stop) => stop()));
  }
});

test('hub-mediated navigation works both ways and stops after either side of the hub is revoked', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mg-mediate-'));
  roots.push(root);
  const cleanup: Array<() => Promise<void>> = [];
  async function start(id: typeof mail | typeof hub | typeof chat) {
    const app = new Hono();
    const provider = loadRuntimeSecrets({ localMode: true, dataDir: join(root, id), env: {} });
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch });
    const origin = server.url.origin;
    const peers = new FederationDirectory({
      id,
      dataDir: provider.dataDir,
      token: provider.internalApiToken,
      selfUrl: origin,
      adminUrl: origin,
      env: {},
      syncIntervalMs: 0,
    });
    cleanup.push(async () => {
      peers.dispose();
      await server.stop(true);
    });
    const auth = registerConsoleAuth(app, {
      id,
      provider,
      now: Date.now,
      getPeer: (key) => peers.getPeer(key),
    });
    registerPeerRoutesWithDirectory(app, auth, peers);
    const setup = await fetch(`${origin}/api/auth/setup`, post({ password: crypto.randomUUID() }));
    expect(setup.status).toBe(200);
    const cookie = setup.headers.get('set-cookie')?.split(';')[0] ?? '';
    return {
      origin,
      peers,
      send: (path: string, body: object, session = cookie) =>
        fetch(`${origin}/api/${path}`, post(body, session)),
    };
  }
  try {
    const mailNode = await start(mail);
    const hubNode = await start(hub);
    const chatNode = await start(chat);

    const inviteCode = async (node: typeof mailNode) => {
      const response = await node.send('federation/invites', {});
      expect(response.status).toBe(200);
      const payload: unknown = await response.json();
      if (!payload || typeof payload !== 'object' || !('invite' in payload)) {
        throw new Error('Invalid invite response');
      }
      const invite = payload.invite;
      if (
        !invite ||
        typeof invite !== 'object' ||
        !('code' in invite) ||
        typeof invite.code !== 'string'
      ) {
        throw new Error('Invalid invite payload');
      }
      return invite.code;
    };
    expect(
      (await hubNode.send('federation/pair', { code: await inviteCode(mailNode) })).status,
    ).toBe(200);
    expect(
      (await chatNode.send('federation/pair', { code: await inviteCode(hubNode) })).status,
    ).toBe(200);

    await Promise.all([mailNode.peers.sync(), chatNode.peers.sync()]);
    expect(mailNode.peers.snapshot().peers.map((peer) => peer.id)).toEqual([hub]);
    expect(mailNode.peers.snapshot().mediated).toMatchObject([
      { id: chat, via: hub, adminUrl: chatNode.origin },
    ]);
    expect(mailNode.peers.getPeer(chat)).toBeUndefined();

    const redeem = async (grant: { url: string; code: string }) => {
      const response = await fetch(grant.url, {
        method: 'POST',
        body: new URLSearchParams({ code: grant.code }),
        redirect: 'manual',
      });
      expect(response.status).toBe(303);
      return response.headers.get('set-cookie')?.split(';')[0] ?? '';
    };

    const toChat = await mailNode.send('sso/start', { target: chat, path: '/settings' });
    expect(toChat.status).toBe(200);
    const chatCookie = await redeem((await toChat.json()) as { url: string; code: string });
    const chatDirectory = () =>
      fetch(`${chatNode.origin}/api/federation/directory`, {
        headers: { cookie: chatCookie },
      });
    expect((await chatDirectory()).status).toBe(200);
    const indirect = sessionClaims(chatCookie);
    expect(indirect.exp - indirect.iat).toBeGreaterThan(24 * 60 * 60);

    const toMail = await chatNode.send(
      'sso/start',
      { target: mail, path: '/settings' },
      chatCookie,
    );
    expect(toMail.status).toBe(200);
    const mailCookie = await redeem((await toMail.json()) as { url: string; code: string });
    expect(
      (
        await fetch(`${mailNode.origin}/api/federation/directory`, {
          headers: { cookie: mailCookie },
        })
      ).status,
    ).toBe(200);

    // Revoking the target side of the hub stops future mediation and invalidates the session.
    expect((await hubNode.send(`federation/peers/${chat}/revoke`, {})).status).toBe(200);
    expect((await chatDirectory()).status).toBe(401);
    expect((await mailNode.send('sso/start', { target: chat })).status).toBe(403);
    await mailNode.peers.sync();
    expect(mailNode.peers.snapshot().mediated).toEqual([]);

    // Revoking the source side of the hub also removes the broker.
    expect((await mailNode.send(`federation/peers/${hub}/revoke`, {})).status).toBe(200);
    expect((await mailNode.send('sso/start', { target: chat })).status).toBe(403);
    expect(mailNode.peers.snapshot().peers).toEqual([]);
  } finally {
    await Promise.all(cleanup.map((stop) => stop()));
  }
});

test('local session survives a restart and stays signed out after global logout and restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'mg-restart-'));
  roots.push(dataDir);
  function start() {
    const app = new Hono();
    const provider = loadRuntimeSecrets({ dataDir, localMode: true, env: {} });
    registerConsoleAuth(app, { id: hub, provider, now: Date.now, getPeer: () => undefined });
    return app;
  }
  const setup = await start().request('/api/auth/setup', post({ password: crypto.randomUUID() }));
  expect(setup.status).toBe(200);
  const cookie = setup.headers.get('set-cookie')?.split(';')[0] ?? '';
  const restarted = start();
  const status = async (app: Hono): Promise<unknown> =>
    (await app.request('/api/auth/status', { headers: { cookie } })).json();
  expect(await status(restarted)).toMatchObject({ authenticated: true });
  expect((await restarted.request('/api/sso/logout', post({}, cookie))).status).toBe(200);
  expect(await status(start())).toMatchObject({ authenticated: false });
});
