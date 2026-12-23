import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  GLOBAL_PROXY_SETTING_KEY,
  GLOBAL_PROXY_SETTINGS_TABLE,
  encryptSecret,
  issueSessionToken,
  type RuntimeSecrets,
} from '@mg/shared';
import { PROXY_UNAVAILABLE_CODE } from '@mg/shared/contracts';
import { createAiProvider } from '../src/ai/providers';
import { channelAliases, channelBindings, providerAccounts } from '../src/chat/db';
import { createChatGatewayRuntime } from '../src/chat/runtime';
import { providerAccountSecretAad } from '../src/chat/providers/types';
import { createWebhookHubAdminApp, createWebhookHubRuntime } from '../src/hub-app';
import { createMailCollectorApp, createMailCollectorRuntime } from '../src/mail';
import { mailAccounts } from '../src/mail/db';
import { mailAccountProxyAad } from '../src/mail/accounts';
import { encryptStoredProxyUrl } from '@mg/shared';
import {
  PROXY_UNAVAILABLE_MESSAGE,
  ProxyHealthMonitor,
  checkEffectiveProxy,
} from '../src/proxy-monitor';
import { probeHttpProxy } from '../src/backup/proxy-probe';
import { getDefaultProxyUrl, setDefaultProxyUrl } from '../src/settings';
import { SystemAlertNotifier } from '../src/system-alerts';
import { createTestSecrets } from './testing';

function makeSecrets(dataDir: string): RuntimeSecrets {
  return {
    ...createTestSecrets(),
    dataDir,
  };
}

function makeAuthCookie(secrets: RuntimeSecrets): string {
  const sessionSecret = createHmac('sha256', secrets.sessionSecret)
    .update('mg/session/webhook-hub/')
    .digest('base64url');
  const { token } = issueSessionToken(sessionSecret, { nowMs: Date.now() });
  return `mg_session_webhook-hub=${token}`;
}

/** Opens a TCP listener that immediately drops or serves 502 so probeHttpProxy fails reliably. */
async function startUnreachablePort(): Promise<number> {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response('down', { status: 502 }),
  });
  const port = server.port ?? 1;
  await server.stop(true);
  return port;
}

describe('ProxyHealthMonitor', () => {
  test('probes Cloudflare first, falls back to gstatic on transient failure, and stops immediately on HTTP 407', async () => {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => new Response('', { status: 204 }),
    });
    const proxyUrl = `http://127.0.0.1:${server.port}`;
    try {
      const fallbackUrls: string[] = [];
      const recovered = await probeHttpProxy(proxyUrl, {
        tcpTimeoutMs: 500,
        httpTimeoutMs: 500,
        fetchImpl: (input) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          fallbackUrls.push(url);
          if (url.includes('cp.cloudflare.com')) {
            return Promise.reject(new Error('timeout'));
          }
          return Promise.resolve(new Response(null, { status: 204 }));
        },
      });
      expect(recovered.ok).toBe(true);
      expect(recovered.statusCode).toBe(204);
      expect(fallbackUrls).toEqual([
        'https://cp.cloudflare.com/generate_204',
        'https://www.gstatic.com/generate_204',
      ]);

      const authUrls: string[] = [];
      const authFailed = await probeHttpProxy(proxyUrl, {
        tcpTimeoutMs: 500,
        httpTimeoutMs: 500,
        fetchImpl: (input) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          authUrls.push(url);
          return Promise.resolve(new Response(null, { status: 407 }));
        },
      });
      expect(authFailed.ok).toBe(false);
      expect(authFailed.statusCode).toBe(407);
      expect(authUrls).toEqual(['https://cp.cloudflare.com/generate_204']);
    } finally {
      await server.stop(true);
    }
  });

  test('debounces proxy_down and proxy_recovered transitions, deduplicates refs, and suppresses manual alerts', async () => {
    let nowMs = 1_000_000;
    let healthy = false;
    let calls = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => new Response('', { status: 204 }),
    });
    const proxyUrl = `http://127.0.0.1:${server.port}`;
    const transitions: string[] = [];

    try {
      const monitor = new ProxyHealthMonitor({
        listMonitoredProxies: () => [
          { url: proxyUrl, source: 'global' },
          { url: `${proxyUrl}/`, source: 'ai:Primary' },
        ],
        getGlobalProxyUrl: () => proxyUrl,
        now: () => nowMs,
        failureThreshold: 3,
        recoveryThreshold: 2,
        probeOptions: {
          targetUrl: 'https://cp.cloudflare.com/generate_204',
          tcpTimeoutMs: 500,
          httpTimeoutMs: 500,
          fetchImpl: () => {
            calls += 1;
            return Promise.resolve(new Response('', { status: healthy ? 204 : 503 }));
          },
        },
        onTransition: (event) => transitions.push(`${event.kind}:${event.sources.join(',')}`),
      });

      // 1st & 2nd failures: below threshold -> stays unknown, no alert yet.
      await monitor.refresh();
      nowMs += 60_000;
      await monitor.refresh();
      expect(calls).toBe(2);
      expect(monitor.getState(proxyUrl)).toBe('unknown');
      expect(transitions).toEqual([]);

      // 3rd failure: reaches threshold -> unhealthy + proxy_down transition.
      nowMs += 60_000;
      await monitor.refresh();
      expect(calls).toBe(3);
      expect(monitor.getState(proxyUrl)).toBe('unhealthy');
      expect(transitions).toEqual(['proxy_down:global,ai:Primary']);

      // Fresh cache check skips another probe.
      const cached = await monitor.checkUrl(proxyUrl, { maxAgeMs: 15_000 });
      expect(cached.ok).toBe(false);
      expect(calls).toBe(3);

      // Single background success does NOT emit recovery yet (recoveryThreshold = 2).
      healthy = true;
      nowMs += 60_000;
      await monitor.refresh();
      expect(monitor.getState(proxyUrl)).toBe('unhealthy');
      expect(transitions).toEqual(['proxy_down:global,ai:Primary']);

      // A failure resets the recovery streak.
      healthy = false;
      nowMs += 60_000;
      await monitor.refresh();
      expect(monitor.getState(proxyUrl)).toBe('unhealthy');
      expect(transitions).toEqual(['proxy_down:global,ai:Primary']);

      // Manual check updates UI state immediately without clearing alertedDown or emitting recovery.
      healthy = true;
      const manualOk = await monitor.checkUrl(proxyUrl, {
        immediateFailure: true,
        suppressAlerts: true,
      });
      expect(manualOk.ok).toBe(true);
      expect(monitor.getState(proxyUrl)).toBe('healthy');
      expect(transitions).toEqual(['proxy_down:global,ai:Primary']);

      // Next background success reaches recoveryThreshold (2) and emits proxy_recovered once.
      nowMs += 60_000;
      await monitor.refresh();
      expect(monitor.getState(proxyUrl)).toBe('healthy');
      expect(transitions).toEqual([
        'proxy_down:global,ai:Primary',
        'proxy_recovered:global,ai:Primary',
      ]);

      // Direct mode never probes.
      const directCheck = await checkEffectiveProxy({
        proxyMode: 'direct',
        globalProxyUrl: proxyUrl,
        monitor,
      });
      expect(directCheck).toEqual({ ok: true, proxyUrl: null });
    } finally {
      await server.stop(true);
    }
  });

  test('AI test endpoint refuses unreachable proxy with actionable message without calling AI', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mg-ai-proxy-guard-'));
    const deadPort = await startUnreachablePort();
    const deadProxy = `http://127.0.0.1:${deadPort}`;
    let aiFetchCalled = false;
    try {
      const secrets = makeSecrets(dir);
      const runtime = createWebhookHubRuntime({
        secrets,
        dbPath: path.join(dir, 'hub.db'),
        disableAuditRetention: true,
        fetchImpl: () => {
          aiFetchCalled = true;
          return Promise.resolve(new Response('{}', { status: 200 }));
        },
      });
      const monitor = new ProxyHealthMonitor({
        listMonitoredProxies: () => [{ url: deadProxy, source: 'global' }],
        getGlobalProxyUrl: () => deadProxy,
        probeOptions: { tcpTimeoutMs: 300, httpTimeoutMs: 300 },
      });
      runtime.proxyMonitor = monitor;
      setDefaultProxyUrl(runtime.db, deadProxy, Date.now(), secrets.encryptKey);

      const provider = createAiProvider(
        runtime.db,
        {
          name: 'Inherited Node',
          baseUrl: 'https://api.example.com/v1',
          model: 'test-model',
          apiKey: 'sk-test-1234',
          priority: 1,
          enabled: true,
          proxyMode: 'inherit',
        },
        secrets.encryptKey,
      );

      const app = createWebhookHubAdminApp(runtime, { distRoot: dir });
      const res = await app.request(`/api/ai/providers/${provider.id}/test`, {
        method: 'POST',
        headers: { cookie: makeAuthCookie(secrets) },
      });
      const body = (await res.json()) as { ok: boolean; code?: string; error?: string };
      expect(res.status).toBe(200);
      expect(body.ok).toBe(false);
      expect(body.code).toBe(PROXY_UNAVAILABLE_CODE);
      expect(body.error).toBe(PROXY_UNAVAILABLE_MESSAGE);
      expect(aiFetchCalled).toBe(false);

      // Saving an unreachable global proxy or creating an AI node with an unreachable custom proxy is blocked (400).
      const saveGlobalRes = await app.request('/api/settings', {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          cookie: makeAuthCookie(secrets),
        },
        body: JSON.stringify({
          defaultProxyUrl: `http://127.0.0.1:${await startUnreachablePort()}`,
        }),
      });
      expect(saveGlobalRes.status).toBe(400);
      const saveGlobalBody = (await saveGlobalRes.json()) as { ok: boolean; code?: string };
      expect(saveGlobalBody.code).toBe(PROXY_UNAVAILABLE_CODE);
      expect(getDefaultProxyUrl(runtime.db, secrets.encryptKey)).toBe(deadProxy);

      const createAiRes = await app.request('/api/ai/providers', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: makeAuthCookie(secrets),
        },
        body: JSON.stringify({
          name: 'Blocked Node',
          baseUrl: 'https://api.example.com/v1',
          model: 'test-model',
          apiKey: 'sk-test-1234',
          priority: 2,
          enabled: true,
          proxyMode: 'custom',
          proxyUrl: deadProxy,
        }),
      });
      expect(createAiRes.status).toBe(400);
      const createAiBody = (await createAiRes.json()) as { ok: boolean; code?: string };
      expect(createAiBody.code).toBe(PROXY_UNAVAILABLE_CODE);

      // Saving an unchanged custom proxy skips live probing; enabling or changing to a dead proxy is blocked (400).
      let mailProxyChecks = 0;
      const mailRuntime = createMailCollectorRuntime({
        secrets,
        dbPath: path.join(dir, 'mail.db'),
        checkCustomProxy: async (url) => {
          mailProxyChecks += 1;
          const r = await monitor.checkUrl(url, { immediateFailure: true, suppressAlerts: true });
          return r.ok ? { ok: true } : { ok: false, error: r.error ?? 'down' };
        },
      });
      try {
        const nowIso = new Date().toISOString();
        mailRuntime.db.db
          .insert(mailAccounts)
          .values({
            id: 'mb-dead-proxy',
            name: 'Dead Mail',
            providerPreset: 'gmail',
            emailAddress: 'dead@gmail.com',
            imapHost: 'imap.gmail.com',
            imapPort: 993,
            imapSecure: true,
            username: 'dead@gmail.com',
            secretEnc: encryptSecret(
              'pw',
              secrets.encryptKey,
              'mail-collector:account:mb-dead-proxy',
            ),
            authType: 'password',
            hubSourceKey: 'mail-collector',
            foldersJson: '["INBOX"]',
            pollIntervalSeconds: 300,
            firstSyncPolicy: 'future_only',
            latestN: 10,
            bodyMaxChars: 8000,
            enabled: false,
            proxyMode: 'custom',
            proxyUrl: encryptStoredProxyUrl(
              deadProxy,
              secrets.encryptKey,
              mailAccountProxyAad('mb-dead-proxy'),
            ),
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
        const mailApp = createMailCollectorApp(mailRuntime);
        const patchUnchangedRes = await mailApp.request('/api/accounts/mb-dead-proxy', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ proxyMode: 'custom', proxyUrl: deadProxy }),
        });
        expect(patchUnchangedRes.status).toBe(200);
        expect(mailProxyChecks).toBe(0);

        const patchChangedRes = await mailApp.request('/api/accounts/mb-dead-proxy', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            proxyMode: 'custom',
            proxyUrl: `http://127.0.0.1:${await startUnreachablePort()}`,
          }),
        });
        expect(patchChangedRes.status).toBe(400);
        const patchChangedBody = (await patchChangedRes.json()) as { code?: string };
        expect(patchChangedBody.code).toBe(PROXY_UNAVAILABLE_CODE);
        expect(mailProxyChecks).toBe(1);
      } finally {
        await mailRuntime.close();
      }

      runtime.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('SystemAlertNotifier', () => {
  test('prefers direct channels on proxy failure and bypasses proxy when only proxied channels exist', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mg-sys-alerts-'));
    const calls: Array<{ url: string; proxy?: string }> = [];
    try {
      const secrets = makeSecrets(dir);
      let nowMs = 10_000_000;
      const chatRuntime = createChatGatewayRuntime({
        secrets,
        dbPath: path.join(dir, 'chat.db'),
        now: () => nowMs,
        fetch: (input: RequestInfo | URL, init?: RequestInit) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const proxy = init && 'proxy' in init ? String(init.proxy) : undefined;
          calls.push({ url, ...(proxy ? { proxy } : {}) });
          return Promise.resolve(
            new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          );
        },
      });
      const nowIso = new Date(nowMs).toISOString();
      const seedDestination = (id: string, proxyMode: 'inherit' | 'direct') => {
        chatRuntime.db.db
          .insert(providerAccounts)
          .values({
            id,
            providerType: 'telegram',
            name: id,
            enabled: true,
            configJson: JSON.stringify({ apiBaseUrl: 'https://api.telegram.org' }),
            secretEnc: encryptSecret(
              JSON.stringify({ botToken: `123:${id}` }),
              secrets.encryptKey,
              providerAccountSecretAad(id),
            ),
            proxyMode,
            proxyUrl: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
        chatRuntime.db.db
          .insert(channelAliases)
          .values({
            id: `alias-${id}`,
            alias: `alias-${id}`,
            displayName: id,
            kind: 'destination',
            enabled: true,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
        chatRuntime.db.db
          .insert(channelBindings)
          .values({
            id: `bind-${id}`,
            channelAliasId: `alias-${id}`,
            providerAccountId: id,
            targetType: 'chat',
            targetId: '10001',
            enabled: true,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
      };

      // Case 1: only proxied channel exists -> force direct bypass on proxy_down.
      seedDestination('proxied-bot', 'inherit');
      chatRuntime.db.client
        .query(
          `CREATE TABLE IF NOT EXISTS "${GLOBAL_PROXY_SETTINGS_TABLE}" (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)`,
        )
        .run();
      chatRuntime.db.client
        .query(
          `INSERT INTO "${GLOBAL_PROXY_SETTINGS_TABLE}" (key, value_json, updated_at) VALUES (?, ?, ?)`,
        )
        .run(GLOBAL_PROXY_SETTING_KEY, JSON.stringify('http://127.0.0.1:7890'), nowIso);

      const notifier = new SystemAlertNotifier({
        chatRuntime,
        now: () => nowMs,
        cooldownMs: 60_000,
      });

      const first = await notifier.notify({
        key: 'proxy_down:test',
        kind: 'proxy_down',
        title: 'Proxy down',
        content: 'dead',
        preferDirect: true,
      });
      expect(first?.deliveredCount).toBe(1);
      expect(first?.usedDirectFallback).toBe(true);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.proxy).toBeUndefined();
      expect(calls[0]?.url).toContain('proxied-bot');

      // Cooldown suppresses duplicate.
      const suppressed = await notifier.notify({
        key: 'proxy_down:test',
        kind: 'proxy_down',
        title: 'Proxy down',
        content: 'dead',
        preferDirect: true,
      });
      expect(suppressed).toBeNull();

      // Case 2: direct channel added -> only direct channel is selected.
      calls.length = 0;
      nowMs += 120_000;
      seedDestination('direct-bot', 'direct');
      const second = await notifier.notify({
        key: 'proxy_down:test',
        kind: 'proxy_down',
        title: 'Proxy down',
        content: 'dead',
        preferDirect: true,
      });
      expect(second?.deliveredCount).toBe(1);
      expect(second?.usedDirectFallback).toBe(false);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toContain('direct-bot');
      expect(calls[0]?.proxy).toBeUndefined();

      await chatRuntime.close();
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore transient Windows WAL handle release delay in temp cleanup.
      }
    }
  });
});
