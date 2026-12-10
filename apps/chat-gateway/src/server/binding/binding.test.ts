import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import { createServiceLogger, loadRuntimeSecrets, type ServiceLogger } from '@mg/shared';
import { z } from 'zod';
import { createChatGatewayApp } from '../index';
import { translateProviderError } from '../diagnostics';
import { PushDeliveryError, type FetchLike } from '../providers';
import { createChatGatewayRuntime, type ChatGatewayRuntime } from '../runtime';
import {
  QQ_INTENT_GROUP_AND_C2C_EVENT,
  matchBindCommand,
  type BindingWebSocketConnectOptions,
  type BindingWebSocketLike,
} from './types';

const TEST_ENV = {
  ADMIN_PASSWORD: 'GatewayAdminPass123!',
  SESSION_SECRET: 's'.repeat(64),
  ENCRYPT_KEY: 'e'.repeat(64),
  INTERNAL_API_TOKEN: 'i'.repeat(64),
};

class MockBindingWebSocket implements BindingWebSocketLike {
  readyState = 1;
  readonly url: string;
  readonly options?: BindingWebSocketConnectOptions;
  readonly sentFrames: Array<Record<string, unknown>> = [];
  closeCalls = 0;
  closeCode?: number;
  closeReason?: string;

  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(url: string, options?: BindingWebSocketConnectOptions) {
    this.url = url;
    this.options = options;
  }

  send(data: string): void {
    this.sentFrames.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls += 1;
    this.closeCode = code;
    this.closeReason = reason;
    this.readyState = 3;
  }

  addEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: unknown) => void,
  ): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: unknown) => void,
  ): void {
    this.listeners.get(type)?.delete(listener);
  }

  emitMessage(payload: Record<string, unknown>): void {
    const raw = JSON.stringify(payload);
    for (const fn of this.listeners.get('message') ?? []) {
      fn({ data: raw });
    }
  }

  emitClose(code: number, reason = ''): void {
    this.readyState = 3;
    for (const fn of this.listeners.get('close') ?? []) {
      fn({ code, reason });
    }
  }

  listenerCount(): number {
    let total = 0;
    for (const set of this.listeners.values()) {
      total += set.size;
    }
    return total;
  }
}

const sessionEnvelopeSchema = z.object({
  ok: z.literal(true),
  session: z.object({
    id: z.string(),
    code: z.string(),
    commandText: z.string(),
    status: z.string(),
    matchedTarget: z
      .object({
        targetType: z.string(),
        targetId: z.string(),
        senderName: z.string().nullable(),
      })
      .nullable(),
    error: z.string().nullable(),
    diagnostic: z
      .object({
        code: z.string(),
        titleZh: z.string(),
        titleEn: z.string(),
        hintZh: z.string(),
        hintEn: z.string(),
      })
      .nullable(),
  }),
});

const runtimes: ChatGatewayRuntime[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (runtimes.length > 0) {
    const rt = runtimes.pop();
    if (rt) await rt.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function waitUntil(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await Bun.sleep(10);
  }
  throw new Error('Timed out waiting for condition');
}

async function createHarness(options?: {
  fetch?: FetchLike;
  createWebSocket?: (url: string, opts?: BindingWebSocketConnectOptions) => BindingWebSocketLike;
  bindingDefaultTtlMs?: number;
  qqHandshakeTimeoutMs?: number;
  bindingGenerateCode?: () => string;
  localMode?: boolean;
  logger?: ServiceLogger;
}) {
  let nowMs = Date.parse('2026-12-10T04:00:00.000Z');
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'mg-cg-s04-'));
  tempDirs.push(dataDir);

  const secrets = loadRuntimeSecrets({
    localMode: options?.localMode ?? false,
    env: options?.localMode ? {} : TEST_ENV,
    dataDir,
  });

  if (options?.localMode && secrets.setupAdminPassword) {
    await secrets.setupAdminPassword(TEST_ENV.ADMIN_PASSWORD);
  }

  const runtime = createChatGatewayRuntime({
    dbPath: ':memory:',
    secrets,
    fetch: options?.fetch,
    createWebSocket: options?.createWebSocket,
    now: () => nowMs,
    bindingDefaultTtlMs: options?.bindingDefaultTtlMs ?? 120_000,
    qqHandshakeTimeoutMs: options?.qqHandshakeTimeoutMs,
    bindingGenerateCode: options?.bindingGenerateCode,
    telegramPollTimeoutSec: 0,
    telegramPollIntervalMs: 10,
    logger: options?.logger,
    startWorker: false,
    autoKickWorker: false,
  });
  runtimes.push(runtime);
  const app = createChatGatewayApp(runtime);

  const loginRes = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: TEST_ENV.ADMIN_PASSWORD }),
  });
  expect(loginRes.status).toBe(200);
  const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

  return {
    runtime,
    app,
    cookie,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    async createAccount(payload: Record<string, unknown>): Promise<string> {
      const res = await app.request('/api/providers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(201);
      const body = z
        .object({ ok: z.literal(true), account: z.object({ id: z.string() }) })
        .parse(await res.json());
      return body.account.id;
    },
  };
}

describe('Slice 04: Binding command matcher & diagnostics', () => {
  it('matches exact 6-digit BIND commands including case-insensitive, @-mentions, and /bind', () => {
    expect(matchBindCommand('BIND 482910', '482910')).toBe(true);
    expect(matchBindCommand('  bind   482910  ', '482910')).toBe(true);
    expect(matchBindCommand('<@bot_openid> BIND 482910', '482910')).toBe(true);
    expect(matchBindCommand('/bind 482910', '482910')).toBe(true);
    expect(matchBindCommand('BIND 482911', '482910')).toBe(false);
    expect(matchBindCommand('BIND 4829109', '482910')).toBe(false);
    expect(matchBindCommand('UNBIND 482910', '482910')).toBe(false);
  });

  it('translates common QQ Official Bot and Telegram API errors into actionable bilingual diagnostics', () => {
    const qqMarkdown = translateProviderError(
      'qq_official',
      new PushDeliveryError('markdown permission denied', {
        code: 'QQ_API_304036',
        retryable: false,
        httpStatus: 400,
        providerCode: 304036,
      }),
    );
    expect(qqMarkdown.category).toBe('format');
    expect(qqMarkdown.titleZh).toContain('Markdown');
    expect(qqMarkdown.hintZh).toContain('纯文本');
    expect(qqMarkdown.hintEn.length).toBeGreaterThan(10);

    const qqQuota = translateProviderError(
      'qq_official',
      new PushDeliveryError('daily quota exceeded', {
        code: 'QQ_API_40034101',
        retryable: false,
        httpStatus: 429,
        providerCode: 40034101,
      }),
    );
    expect(qqQuota.category).toBe('quota');
    expect(qqQuota.hintZh).toContain('1000');

    const qqWhitelist = translateProviderError(
      'qq_official',
      new PushDeliveryError('request ip not in whitelist', {
        code: 'QQ_TOKEN_100004',
        retryable: false,
        httpStatus: 403,
        providerCode: 100004,
      }),
    );
    expect(qqWhitelist.category).toBe('auth');
    expect(qqWhitelist.titleZh).toContain('白名单');

    const tgBlocked = translateProviderError(
      'telegram',
      new PushDeliveryError('Forbidden: bot was blocked by the user', {
        code: 'TELEGRAM_API_403',
        retryable: false,
        httpStatus: 403,
        providerCode: 403,
      }),
    );
    expect(tgBlocked.category).toBe('permission');
    expect(tgBlocked.titleZh).toContain('拉黑');
    expect(tgBlocked.hintZh).toContain('/start');

    const tgChatNotFound = translateProviderError(
      'telegram',
      new PushDeliveryError('Bad Request: chat not found', {
        code: 'TELEGRAM_API_400',
        retryable: false,
        httpStatus: 400,
        providerCode: 400,
      }),
    );
    expect(tgChatNotFound.category).toBe('target');
    expect(tgChatNotFound.titleZh).toContain('Chat ID');

    const tgWebhookConflict = translateProviderError(
      'telegram',
      new PushDeliveryError("Conflict: can't use getUpdates method while webhook is active", {
        code: 'TELEGRAM_API_409',
        retryable: false,
        httpStatus: 409,
        providerCode: 409,
      }),
    );
    expect(tgWebhookConflict.category).toBe('conflict');
    expect(tgWebhookConflict.hintZh).toContain('deleteWebhook');
  });
});

describe('Slice 04: Temporary binding sessions (QQ WS & Telegram getUpdates)', () => {
  it('completes QQ Gateway WS op=10/2/1 handshake with proxy, captures C2C/Group openid, and tears down immediately with zero leaks', async () => {
    const sockets: MockBindingWebSocket[] = [];
    const seenProxies: Array<string | undefined> = [];

    const mockFetch: FetchLike = (input, init) => {
      const url = String(input);
      seenProxies.push(init?.proxy);
      if (url.includes('getAppAccessToken')) {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: 'qq-tok-1', expires_in: 7200 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.endsWith('/gateway')) {
        return Promise.resolve(
          new Response(JSON.stringify({ url: 'wss://api.bot.qq.com/websocket/' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    };

    const harness = await createHarness({
      fetch: mockFetch,
      createWebSocket: (url, opts) => {
        const sock = new MockBindingWebSocket(url, opts);
        sockets.push(sock);
        return sock;
      },
      bindingGenerateCode: () => '482910',
    });

    const accountId = await harness.createAccount({
      providerType: 'qq_official',
      name: 'Main QQ Bot',
      config: { appId: '1020001' },
      secret: { appSecret: 'qq-sec-1' },
      proxyUrl: 'http://127.0.0.1:7890',
    });

    const createRes = await harness.app.request('/api/binding-sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: harness.cookie },
      body: JSON.stringify({ providerAccountId: accountId }),
    });
    expect(createRes.status).toBe(201);
    const created = sessionEnvelopeSchema.parse(await createRes.json()).session;
    expect(created.commandText).toBe('BIND 482910');

    await waitUntil(() => sockets.length === 1);
    const ws = sockets[0];
    expect(ws).toBeDefined();
    expect(ws?.options?.proxy).toBe('http://127.0.0.1:7890');
    expect(seenProxies).toEqual(['http://127.0.0.1:7890', 'http://127.0.0.1:7890']);

    // Server sends op=10 Hello (short heartbeat interval for testing op=1)
    ws?.emitMessage({ op: 10, d: { heartbeat_interval: 30 } });
    expect(ws?.sentFrames[0]).toMatchObject({
      op: 2,
      d: {
        token: 'QQBot qq-tok-1',
        intents: QQ_INTENT_GROUP_AND_C2C_EVENT,
      },
    });

    // Server sends READY (s=1) and heartbeat fires op=1 with d=1
    ws?.emitMessage({ op: 0, s: 1, t: 'READY', d: { session_id: 'sess-1' } });
    await waitUntil(() => ws?.sentFrames.some((f) => f.op === 1 && f.d === 1) ?? false);

    // Unrelated message must NOT match
    ws?.emitMessage({
      op: 0,
      s: 2,
      t: 'C2C_MESSAGE_CREATE',
      d: { content: 'BIND 999999', author: { user_openid: 'wrong-user', username: 'Other' } },
    });
    const midRes = await harness.app.request(`/api/binding-sessions/${created.id}`, {
      headers: { Cookie: harness.cookie },
    });
    expect(sessionEnvelopeSchema.parse(await midRes.json()).session.status).toBe('listening');

    // Matching C2C message captures user_openid and tears down immediately
    ws?.emitMessage({
      op: 0,
      s: 3,
      t: 'C2C_MESSAGE_CREATE',
      d: {
        content: 'BIND 482910',
        author: { user_openid: 'USER_OPENID_ABC', username: 'Alice' },
      },
    });

    const finalRes = await harness.app.request(`/api/binding-sessions/${created.id}`, {
      headers: { Cookie: harness.cookie },
    });
    const matched = sessionEnvelopeSchema.parse(await finalRes.json()).session;
    expect(matched.status).toBe('matched');
    expect(matched.matchedTarget).toEqual({
      targetType: 'c2c',
      targetId: 'USER_OPENID_ABC',
      senderName: 'Alice',
    });
    expect(ws?.closeCalls).toBe(1);
    expect(ws?.listenerCount()).toBe(0);
    expect(harness.runtime.bindingSessions.getResourceSnapshot()).toEqual({
      activeSessions: 0,
      openSockets: 0,
      activeTimers: 0,
      activePollers: 0,
    });

    // Also verify GROUP_AT_MESSAGE_CREATE capture
    const groupRes = await harness.app.request('/api/binding-sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: harness.cookie },
      body: JSON.stringify({ providerAccountId: accountId }),
    });
    const groupSession = sessionEnvelopeSchema.parse(await groupRes.json()).session;
    await waitUntil(() => sockets.length === 2);
    const groupWs = sockets[1];
    groupWs?.emitMessage({ op: 10, d: { heartbeat_interval: 10_000 } });
    groupWs?.emitMessage({ op: 0, s: 1, t: 'READY', d: {} });
    groupWs?.emitMessage({
      op: 0,
      s: 2,
      t: 'GROUP_AT_MESSAGE_CREATE',
      d: {
        content: '<@bot_id> bind 482910',
        group_openid: 'GROUP_OPENID_XYZ',
        author: { member_openid: 'MEM_1', member_nickname: 'Ops Lead' },
      },
    });
    const groupDone = sessionEnvelopeSchema.parse(
      await (
        await harness.app.request(`/api/binding-sessions/${groupSession.id}`, {
          headers: { Cookie: harness.cookie },
        })
      ).json(),
    ).session;
    expect(groupDone.status).toBe('matched');
    expect(groupDone.matchedTarget).toEqual({
      targetType: 'group',
      targetId: 'GROUP_OPENID_XYZ',
      senderName: 'Ops Lead',
    });
    expect(groupWs?.closeCalls).toBe(1);
    expect(harness.runtime.bindingSessions.getResourceSnapshot()).toEqual({
      activeSessions: 0,
      openSockets: 0,
      activeTimers: 0,
      activePollers: 0,
    });
  });

  it('cleans up QQ WS sockets and timers with zero leaks on TTL expiry and manual cancellation', async () => {
    const sockets: MockBindingWebSocket[] = [];
    const mockFetch: FetchLike = (input) => {
      const url = String(input);
      if (url.includes('getAppAccessToken')) {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: 'qq-tok-ttl', expires_in: 7200 }), {
            status: 200,
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ url: 'wss://api.bot.qq.com/websocket/' }), {
          status: 200,
        }),
      );
    };

    const harness = await createHarness({
      fetch: mockFetch,
      createWebSocket: (url, opts) => {
        const sock = new MockBindingWebSocket(url, opts);
        sockets.push(sock);
        return sock;
      },
      bindingDefaultTtlMs: 80,
      bindingGenerateCode: () => '112233',
    });
    const accountId = await harness.createAccount({
      providerType: 'qq_official',
      name: 'Expiry QQ Bot',
      config: { appId: '1020002' },
      secret: { appSecret: 'qq-sec-2' },
    });

    // 1. TTL expiry test
    const createRes = await harness.app.request('/api/binding-sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: harness.cookie },
      body: JSON.stringify({ providerAccountId: accountId }),
    });
    const sess = sessionEnvelopeSchema.parse(await createRes.json()).session;
    await waitUntil(() => sockets.length === 1);
    sockets[0]?.emitMessage({ op: 10, d: { heartbeat_interval: 25 } });
    sockets[0]?.emitMessage({ op: 0, s: 1, t: 'READY', d: {} });
    expect(harness.runtime.bindingSessions.getResourceSnapshot().openSockets).toBe(1);

    await waitUntil(
      () => harness.runtime.bindingSessions.getSession(sess.id)?.status === 'expired',
    );
    expect(sockets[0]?.closeCalls).toBe(1);
    expect(sockets[0]?.listenerCount()).toBe(0);
    expect(harness.runtime.bindingSessions.getResourceSnapshot()).toEqual({
      activeSessions: 0,
      openSockets: 0,
      activeTimers: 0,
      activePollers: 0,
    });

    // 2. Manual cancel test
    const createRes2 = await harness.app.request('/api/binding-sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: harness.cookie },
      body: JSON.stringify({ providerAccountId: accountId, ttlSeconds: 120 }),
    });
    const sess2 = sessionEnvelopeSchema.parse(await createRes2.json()).session;
    await waitUntil(() => sockets.length === 2);
    sockets[1]?.emitMessage({ op: 10, d: { heartbeat_interval: 5000 } });

    const cancelRes = await harness.app.request(`/api/binding-sessions/${sess2.id}`, {
      method: 'DELETE',
      headers: { Cookie: harness.cookie },
    });
    expect(cancelRes.status).toBe(200);
    expect(sessionEnvelopeSchema.parse(await cancelRes.json()).session.status).toBe('cancelled');
    expect(sockets[1]?.closeCalls).toBe(1);
    expect(harness.runtime.bindingSessions.getResourceSnapshot()).toEqual({
      activeSessions: 0,
      openSockets: 0,
      activeTimers: 0,
      activePollers: 0,
    });
  });

  it('captures Telegram chat_id via getUpdates polling, tears down immediately, and handles 409 webhook conflict + TTL expiry cleanly', async () => {
    let pollStep = 0;
    const seenOffsets: Array<number | undefined> = [];

    const mockFetch: FetchLike = (_input, init) => {
      const rawBody = typeof init?.body === 'string' ? init.body : '{}';
      const payload = JSON.parse(rawBody) as { offset?: number };
      seenOffsets.push(payload.offset);
      pollStep += 1;
      if (pollStep === 1) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              result: [
                {
                  update_id: 100,
                  message: {
                    text: 'hello unrelated',
                    chat: { id: 1111, type: 'private' },
                    from: { first_name: 'Bob' },
                  },
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      if (pollStep === 2) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              result: [
                {
                  update_id: 101,
                  message: {
                    text: 'BIND 778899',
                    chat: { id: -1001234567890, type: 'supergroup', title: 'Alerts Group' },
                    from: { first_name: 'Ada', last_name: 'Lovelace', username: 'ada' },
                  },
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      // 3rd call simulates 409 Conflict (webhook active)
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: false,
            error_code: 409,
            description: "Conflict: can't use getUpdates method while webhook is active",
          }),
          { status: 409 },
        ),
      );
    };

    const harness = await createHarness({
      fetch: mockFetch,
      bindingGenerateCode: () => '778899',
    });

    const accountId = await harness.createAccount({
      providerType: 'telegram',
      name: 'Main TG Bot',
      config: {},
      secret: { botToken: '123456:TG_SECRET_TOKEN' },
    });

    const createRes = await harness.app.request('/api/binding-sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: harness.cookie },
      body: JSON.stringify({ providerAccountId: accountId }),
    });
    const session = sessionEnvelopeSchema.parse(await createRes.json()).session;

    await waitUntil(
      () => harness.runtime.bindingSessions.getSession(session.id)?.status === 'matched',
    );
    const matched = harness.runtime.bindingSessions.getSession(session.id);
    expect(matched?.matchedTarget).toMatchObject({
      targetType: 'chat',
      targetId: '-1001234567890',
      senderName: 'Alerts Group (Ada Lovelace)',
    });
    expect(seenOffsets).toEqual([undefined, 101]);

    // Resource snapshot confirms zero leaked pollers/timers immediately after match.
    expect(harness.runtime.bindingSessions.getResourceSnapshot()).toEqual({
      activeSessions: 0,
      openSockets: 0,
      activeTimers: 0,
      activePollers: 0,
    });
    expect(pollStep).toBe(2);

    // 409 webhook conflict fails with actionable diagnostic & zero leaks
    const conflictRes = await harness.app.request('/api/binding-sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: harness.cookie },
      body: JSON.stringify({ providerAccountId: accountId }),
    });
    const conflictSess = sessionEnvelopeSchema.parse(await conflictRes.json()).session;
    await waitUntil(
      () => harness.runtime.bindingSessions.getSession(conflictSess.id)?.status === 'failed',
    );
    const failed = harness.runtime.bindingSessions.getSession(conflictSess.id);
    expect(failed?.diagnostic?.category).toBe('conflict');
    expect(failed?.diagnostic?.hintZh).toContain('deleteWebhook');
    expect(harness.runtime.bindingSessions.getResourceSnapshot()).toEqual({
      activeSessions: 0,
      openSockets: 0,
      activeTimers: 0,
      activePollers: 0,
    });

    // Real platform-clock TTL expiry test: verifies Telegram poller stops and leaves zero leaks.
    const idleHarness = await createHarness({
      fetch: () =>
        Promise.resolve(new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 })),
      bindingDefaultTtlMs: 60,
      bindingGenerateCode: () => '334455',
    });
    const idleTgId = await idleHarness.createAccount({
      providerType: 'telegram',
      name: 'Expiry TG Bot',
      config: {},
      secret: { botToken: '123456:TG_EXPIRY_TOKEN' },
    });
    const expRes = await idleHarness.app.request('/api/binding-sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: idleHarness.cookie },
      body: JSON.stringify({ providerAccountId: idleTgId }),
    });
    const expSess = sessionEnvelopeSchema.parse(await expRes.json()).session;
    await waitUntil(
      () => idleHarness.runtime.bindingSessions.getSession(expSess.id)?.status === 'expired',
    );
    expect(idleHarness.runtime.bindingSessions.getResourceSnapshot()).toEqual({
      activeSessions: 0,
      openSockets: 0,
      activeTimers: 0,
      activePollers: 0,
    });
  });

  it('fails fast on QQ Gateway WS handshake timeout without READY and emits secret-free diagnostic logs', async () => {
    const logs: string[] = [];
    const logger = createServiceLogger({
      service: 'chat-gateway',
      level: 'info',
      write: (line) => logs.push(line),
    });
    const sockets: MockBindingWebSocket[] = [];

    const mockFetch: FetchLike = (input) => {
      const url = String(input);
      if (url.includes('getAppAccessToken')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ access_token: 'SUPER_SECRET_QQ_TOKEN', expires_in: 7200 }),
            {
              status: 200,
            },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ url: 'wss://api.sgroup.qq.com/websocket' }), { status: 200 }),
      );
    };

    const harness = await createHarness({
      fetch: mockFetch,
      createWebSocket: (url, opts) => {
        const sock = new MockBindingWebSocket(url, opts);
        sockets.push(sock);
        return sock;
      },
      bindingDefaultTtlMs: 120_000,
      qqHandshakeTimeoutMs: 60,
      bindingGenerateCode: () => '654321',
      logger,
    });

    const accountId = await harness.createAccount({
      providerType: 'qq_official',
      name: 'Timeout QQ Bot',
      config: { appId: '1020099' },
      secret: { appSecret: 'SUPER_SECRET_QQ_APP_SECRET' },
    });

    const res = await harness.app.request('/api/binding-sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: harness.cookie },
      body: JSON.stringify({ providerAccountId: accountId }),
    });
    const sess = sessionEnvelopeSchema.parse(await res.json()).session;
    await waitUntil(() => sockets.length === 1);

    // Server never sends READY -> must fail fast at handshake timeout, not wait 120s.
    await waitUntil(() => harness.runtime.bindingSessions.getSession(sess.id)?.status === 'failed');
    const failed = harness.runtime.bindingSessions.getSession(sess.id);
    expect(failed?.diagnostic?.code).toBe('QQ_WS_TIMEOUT');
    expect(sockets[0]?.closeCalls).toBe(1);
    expect(harness.runtime.bindingSessions.getResourceSnapshot()).toEqual({
      activeSessions: 0,
      openSockets: 0,
      activeTimers: 0,
      activePollers: 0,
    });

    const combinedLogs = logs.join('\n');
    expect(combinedLogs).toContain('Started temporary binding session');
    expect(combinedLogs).toContain('Requesting QQ Gateway WSS endpoint');
    expect(combinedLogs).toContain('Acquired QQ Gateway WSS endpoint');
    expect(combinedLogs).toContain('Session failed and closed listener');
    expect(combinedLogs).not.toContain('SUPER_SECRET_QQ_TOKEN');
    expect(combinedLogs).not.toContain('SUPER_SECRET_QQ_APP_SECRET');
  });
});

describe('Slice 04: Credential verification, test push, overview & internal token endpoints', () => {
  it('verifies QQ/Telegram credentials (draft & saved) and returns bilingual diagnostics on test push errors', async () => {
    const mockFetch: FetchLike = (input) => {
      const url = String(input);
      if (url.includes('getAppAccessToken')) {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: 'qq-tok-verify', expires_in: 7200 }), {
            status: 200,
          }),
        );
      }
      if (url.includes('/v2/users/')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ err_code: 40034101, message: 'proactive daily quota limit exceeded' }),
            { status: 429 },
          ),
        );
      }
      if (url.includes('/getMe')) {
        if (url.includes('bad-token')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' }),
              { status: 401 },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              result: { id: 998877, first_name: 'Gateway Notify Bot', username: 'mg_notify_bot' },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes('/sendMessage')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, result: { message_id: 501 } }), {
            status: 200,
          }),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    };

    const harness = await createHarness({ fetch: mockFetch });

    // 1. Draft Telegram verify success
    const tgVerifyOk = await harness.app.request('/api/providers/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: harness.cookie },
      body: JSON.stringify({
        providerType: 'telegram',
        config: {},
        secret: { botToken: '12345:good-token' },
      }),
    });
    expect(tgVerifyOk.status).toBe(200);
    const tgVerifyOkBody = (await tgVerifyOk.json()) as {
      ok: boolean;
      verified: boolean;
      result?: { identity: { username?: string } };
    };
    expect(tgVerifyOkBody.ok).toBe(true);
    expect(tgVerifyOkBody.result?.identity.username).toBe('mg_notify_bot');

    // 2. Draft Telegram verify failure returns bilingual diagnostic
    const tgVerifyBad = await harness.app.request('/api/providers/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: harness.cookie },
      body: JSON.stringify({
        providerType: 'telegram',
        config: {},
        secret: { botToken: '12345:bad-token' },
      }),
    });
    expect(tgVerifyBad.status).toBe(200);
    const tgVerifyBadBody = (await tgVerifyBad.json()) as {
      ok: boolean;
      diagnostic?: { titleZh: string; titleEn: string; category: string };
    };
    expect(tgVerifyBadBody.ok).toBe(false);
    expect(tgVerifyBadBody.diagnostic?.category).toBe('auth');
    expect(tgVerifyBadBody.diagnostic?.titleZh).toContain('Token');

    // 3. Saved QQ account verify + test-push diagnostic
    const qqId = await harness.createAccount({
      providerType: 'qq_official',
      name: 'QQ Prod',
      config: { appId: '1029999' },
      secret: { appSecret: 'qq-secret' },
    });

    const qqVerify = await harness.app.request(`/api/providers/${qqId}/verify`, {
      method: 'POST',
      headers: { Cookie: harness.cookie },
    });
    expect(qqVerify.status).toBe(200);
    const qqVerifyBody = (await qqVerify.json()) as {
      ok: boolean;
      result?: { identity: { id?: string; tokenExpiresInSec?: number } };
    };
    expect(qqVerifyBody.ok).toBe(true);
    expect(qqVerifyBody.result?.identity.id).toBe('1029999');
    expect(qqVerifyBody.result?.identity.tokenExpiresInSec).toBe(7200);

    const qqTestPush = await harness.app.request(`/api/providers/${qqId}/test-push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: harness.cookie },
      body: JSON.stringify({
        targetType: 'c2c',
        targetId: 'USER_OPENID_1',
        title: 'Probe',
        content: 'Hello',
        format: 'markdown',
      }),
    });
    expect(qqTestPush.status).toBe(200);
    const qqTestPushBody = (await qqTestPush.json()) as {
      ok: boolean;
      delivered: boolean;
      diagnostic?: { category: string; titleZh: string; hintZh: string };
    };
    expect(qqTestPushBody.ok).toBe(false);
    expect(qqTestPushBody.delivered).toBe(false);
    expect(qqTestPushBody.diagnostic?.category).toBe('quota');
    expect(qqTestPushBody.diagnostic?.hintZh).toContain('1000');

    // 4. Saved Telegram account test-push success
    const tgId = await harness.createAccount({
      providerType: 'telegram',
      name: 'TG Prod',
      config: {},
      secret: { botToken: '12345:good-token' },
    });
    const tgTestPush = await harness.app.request(`/api/providers/${tgId}/test-push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: harness.cookie },
      body: JSON.stringify({
        targetType: 'chat',
        targetId: '12345678',
      }),
    });
    expect(tgTestPush.status).toBe(200);
    const tgTestPushBody = (await tgTestPush.json()) as {
      ok: boolean;
      delivered: boolean;
      result?: { providerMessageId?: string; chunkCount: number };
    };
    expect(tgTestPushBody.ok).toBe(true);
    expect(tgTestPushBody.delivered).toBe(true);
    expect(tgTestPushBody.result?.providerMessageId).toBe('501');
  });

  it('supports overview summary and internal token reveal/verify/rotate in local mode vs production mode', async () => {
    const localHarness = await createHarness({ localMode: true });

    // Overview works on clean DB
    const overviewRes = await localHarness.app.request('/api/overview', {
      headers: { Cookie: localHarness.cookie },
    });
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as {
      ok: boolean;
      date: string;
      deliveries: { deliveredToday: number; retrying: number; deadLetter: number };
      providers: { total: number; enabled: number };
      quotas: unknown[];
    };
    expect(overview.ok).toBe(true);
    expect(overview.date).toBe('2026-12-10');
    expect(overview.deliveries.deliveredToday).toBe(0);

    // Settings reports local capabilities without leaking plaintext token
    const settingsRes = await localHarness.app.request('/api/settings', {
      headers: { Cookie: localHarness.cookie },
    });
    const settingsBody = (await settingsRes.json()) as {
      ok: boolean;
      runtime: {
        mode: string;
        internalApiTokenConfigured: boolean;
        internalApiTokenPreview: string | null;
        canChangePassword: boolean;
        canRotateInternalToken: boolean;
      };
    };
    expect(settingsBody.runtime.mode).toBe('local');
    expect(settingsBody.runtime.canChangePassword).toBe(true);
    expect(settingsBody.runtime.canRotateInternalToken).toBe(true);
    expect(settingsBody.runtime.internalApiTokenPreview).toContain('••••');

    // Reveal token
    const revealRes = await localHarness.app.request('/api/settings/internal-token/reveal', {
      method: 'POST',
      headers: { Cookie: localHarness.cookie },
    });
    const revealed = (await revealRes.json()) as { ok: boolean; internalApiToken: string };
    expect(revealed.ok).toBe(true);
    const initialToken = revealed.internalApiToken;
    expect(initialToken.length).toBeGreaterThanOrEqual(32);

    // Verify match & mismatch
    const verifyGood = await localHarness.app.request('/api/settings/internal-token/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: localHarness.cookie },
      body: JSON.stringify({ token: initialToken }),
    });
    expect(((await verifyGood.json()) as { matched: boolean }).matched).toBe(true);

    const verifyWrong = await localHarness.app.request('/api/settings/internal-token/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: localHarness.cookie },
      body: JSON.stringify({ token: 'wrong-token' }),
    });
    expect(((await verifyWrong.json()) as { matched: boolean }).matched).toBe(false);

    // Rotate token in local mode updates live internal Bearer auth immediately
    const rotateRes = await localHarness.app.request('/api/settings/internal-token/rotate', {
      method: 'POST',
      headers: { Cookie: localHarness.cookie },
    });
    expect(rotateRes.status).toBe(200);
    const rotated = (await rotateRes.json()) as { ok: boolean; internalApiToken: string };
    expect(rotated.internalApiToken).not.toBe(initialToken);

    const oldBearerRes = await localHarness.app.request('/internal/v1/channels', {
      headers: { Authorization: `Bearer ${initialToken}` },
    });
    expect(oldBearerRes.status).toBe(401);

    const newBearerRes = await localHarness.app.request('/internal/v1/channels', {
      headers: { Authorization: `Bearer ${rotated.internalApiToken}` },
    });
    expect(newBearerRes.status).toBe(200);

    // Production mode rejects in-app rotation with 400
    const prodHarness = await createHarness({ localMode: false });
    const prodRotate = await prodHarness.app.request('/api/settings/internal-token/rotate', {
      method: 'POST',
      headers: { Cookie: prodHarness.cookie },
    });
    expect(prodRotate.status).toBe(400);
  });
});
