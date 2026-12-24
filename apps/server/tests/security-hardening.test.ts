import { describe, expect, it } from 'bun:test';
import {
  ADMIN_CONSOLE_CSP,
  BodyTooLargeError,
  ENCRYPTED_PROXY_PREFIX,
  computeInboundHmac,
  loadRuntimeSecrets,
  preserveRedactedProxyUrl,
  readResponseTextWithLimit,
  redactProxyCredentials,
} from '@mg/shared';
import { runAuditRetentionPass } from '../src/audit/retention';
import { requestChatCompletion } from '../src/ai/openai-client';
import { createAiProvider, loadAiProviderConfig, updateAiProvider } from '../src/ai/providers';
import { dedupKeys, openWebhookHubDatabase } from '../src/db';
import { createWebhookHubAdminApp, createWebhookHubPublicApp } from '../src/hub-app';
import { buildFetchInit } from '../src/chat/providers/types';
import {
  getDefaultProxyUrl,
  readSetting,
  setDefaultProxyUrl,
  OUTBOUND_PROXY_SETTING_KEY,
} from '../src/settings';
import { createTestPublicApp, createTestRuntime, seedSource } from './testing';

const NOW_MS = 1_700_000_000_000;
const ENCRYPT_KEY = 'test-encrypt-key-with-plenty-of-entropy-123456';
const SESSION_SECRET = 'test-session-secret-with-plenty-of-entropy-1234';

describe('security hardening items 1-9', () => {
  it('sets security headers, CSP, optional HSTS, and blocks cross-origin state-changing CSRF requests', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const publicApp = createWebhookHubPublicApp(runtime, { cookieSecure: true });
      const pubRes = await publicApp.request('/health');
      expect(pubRes.status).toBe(200);
      expect(pubRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(pubRes.headers.get('x-frame-options')).toBe('DENY');
      expect(pubRes.headers.get('referrer-policy')).toBe('no-referrer');
      expect(pubRes.headers.get('strict-transport-security')).toContain('max-age=');

      const adminApp = createWebhookHubAdminApp(runtime, { cookieSecure: true });
      const healthRes = await adminApp.request('/api/health');
      expect(healthRes.headers.get('content-security-policy')).toBe(ADMIN_CONSOLE_CSP);
      expect(healthRes.headers.get('strict-transport-security')).toContain('max-age=');

      const crossOrigin = await adminApp.request('http://localhost:3001/api/auth/login', {
        method: 'POST',
        headers: {
          host: 'localhost:3001',
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ password: 'x' }),
      });
      expect(crossOrigin.status).toBe(403);

      const crossSiteFetch = await adminApp.request('http://localhost:3001/api/auth/login', {
        method: 'POST',
        headers: {
          host: 'localhost:3001',
          'sec-fetch-site': 'cross-site',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ password: 'x' }),
      });
      expect(crossSiteFetch.status).toBe(403);

      const sameOrigin = await adminApp.request('http://localhost:3001/api/auth/login', {
        method: 'POST',
        headers: {
          host: 'localhost:3001',
          origin: 'http://localhost:3001',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ password: 'wrong' }),
      });
      expect(sameOrigin.status).toBe(401);
    } finally {
      runtime.close();
    }
  });

  it('rejects short SESSION_SECRET or ENCRYPT_KEY in production mode', () => {
    expect(() =>
      loadRuntimeSecrets({
        localMode: false,
        env: {
          ADMIN_PASSWORD: 'strong-password-1234',
          SESSION_SECRET: 'too-short',
          ENCRYPT_KEY: ENCRYPT_KEY,
        },
      }),
    ).toThrow(/SESSION_SECRET/);

    expect(() =>
      loadRuntimeSecrets({
        localMode: false,
        env: {
          ADMIN_PASSWORD: 'strong-password-1234',
          SESSION_SECRET: SESSION_SECRET,
          ENCRYPT_KEY: 'too-short',
        },
      }),
    ).toThrow(/ENCRYPT_KEY/);
  });

  it('encrypts stored proxy URLs, redacts API views, and preserves credentials on redacted updates', () => {
    const db = openWebhookHubDatabase(':memory:');
    try {
      const secretProxy = 'http://alice:s3cr3t@proxy.example:8080';
      setDefaultProxyUrl(db, secretProxy, NOW_MS, ENCRYPT_KEY);

      const storedRaw = readSetting(db, OUTBOUND_PROXY_SETTING_KEY);
      expect(typeof storedRaw).toBe('string');
      expect((storedRaw as string).startsWith(ENCRYPTED_PROXY_PREFIX)).toBe(true);
      expect(String(storedRaw)).not.toContain('s3cr3t');
      expect(getDefaultProxyUrl(db, ENCRYPT_KEY)).toBe(secretProxy);

      const redacted = redactProxyCredentials(secretProxy);
      expect(redacted).toBe('http://***@proxy.example:8080');
      expect(preserveRedactedProxyUrl(redacted, secretProxy)).toBe(secretProxy);

      const created = createAiProvider(
        db,
        {
          name: 'node',
          baseUrl: 'https://api.example/v1',
          apiKey: 'sk-test-123',
          model: 'gpt-test',
          priority: 1,
          enabled: true,
          proxyMode: 'custom',
          proxyUrl: secretProxy,
        },
        ENCRYPT_KEY,
        NOW_MS,
      );
      expect(created.proxyUrl).toBe(redacted);

      const loaded = loadAiProviderConfig(db, created.id, ENCRYPT_KEY);
      expect(loaded?.proxyUrl).toBe(secretProxy);

      const updated = updateAiProvider(
        db,
        created.id,
        { name: 'renamed', proxyUrl: redacted },
        ENCRYPT_KEY,
        NOW_MS + 1000,
      );
      expect(updated?.proxyUrl).toBe(redacted);
      expect(loadAiProviderConfig(db, created.id, ENCRYPT_KEY)?.proxyUrl).toBe(secretProxy);
    } finally {
      db.close();
    }
  });

  it('enables PRAGMA secure_delete and prunes expired dedup keys and terminal module records', () => {
    const db = openWebhookHubDatabase(':memory:');
    try {
      const pragma = db.client.query<{ secure_delete: number }, []>('PRAGMA secure_delete;').get();
      expect(pragma?.secure_delete).toBe(1);

      db.db
        .insert(dedupKeys)
        .values({
          sourceKey: 's1',
          dedupKey: 'expired-key',
          expiresAt: NOW_MS - 1000,
          createdAt: NOW_MS - 5000,
        })
        .run();

      const oldIso = new Date(NOW_MS - 40 * 24 * 60 * 60 * 1000).toISOString();
      const freshIso = new Date(NOW_MS - 1000).toISOString();
      db.client
        .query(
          `INSERT INTO mail_accounts (
            id, name, email_address, imap_host, username, secret_enc, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run('m1', 'Mail', 'ops@example.com', 'imap.example.com', 'ops', 'enc', oldIso, oldIso);
      db.client
        .query(
          `INSERT INTO push_outbox (
            id, idempotency_key, event_id, source_key, payload_json, status, next_attempt_at,
            created_at, updated_at
          ) VALUES
            ('o-old', 'ik-old', 'e-old', 's1', '{}', 'delivered', 0, ?, ?),
            ('o-pending', 'ik-pending', 'e-pending', 's1', '{}', 'pending', 0, ?, ?)`,
        )
        .run(oldIso, oldIso, oldIso, oldIso);
      db.client
        .query(
          `INSERT INTO delivery_jobs (
            id, dispatch_id, event_id, channel_alias_id, channel_alias, binding_id,
            provider_account_id, provider_type, target_type, target_id, content,
            next_attempt_at, status, created_at, updated_at
          ) VALUES
            ('d-old', 'disp-old', 'e-old', 'ca1', 'alerts', 'b1', 'pa1', 'telegram', 'chat', '1', 'x', 0, 'delivered', ?, ?),
            ('d-fresh', 'disp-fresh', 'e-fresh', 'ca1', 'alerts', 'b1', 'pa1', 'telegram', 'chat', '1', 'x', 0, 'delivered', ?, ?)`,
        )
        .run(oldIso, oldIso, freshIso, freshIso);
      db.client
        .query(
          `INSERT INTO poll_logs (id, account_id, folder, status, started_at, finished_at)
           VALUES ('p-old', 'm1', 'INBOX', 'ok', ?, ?), ('p-fresh', 'm1', 'INBOX', 'ok', ?, ?)`,
        )
        .run(oldIso, oldIso, freshIso, freshIso);

      const res = runAuditRetentionPass(db, NOW_MS);
      expect(res.dedupKeysDeleted).toBe(1);
      expect(res.outboxDeleted).toBe(1);
      expect(res.deliveryJobsDeleted).toBe(1);
      expect(res.pollLogsDeleted).toBe(1);
    } finally {
      db.close();
    }
  });

  it('rejects replayed HMAC requests even when dedupWindowSeconds is 0', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const secret = 'hmac-replay-secret';
      seedSource(runtime, {
        key: 'hmac-zero-dedup',
        name: 'HMAC zero dedup',
        dedupWindowSeconds: 0,
        auth: { type: 'hmac', algorithm: 'sha256', encoding: 'hex', payloadMode: 'raw-body+ts' },
        authSecret: secret,
        adapter: {
          type: 'generic_json',
          mapping: {
            titlePath: 'title',
            contentPath: 'text',
          },
        },
      });
      const app = createTestPublicApp(runtime);
      const body = JSON.stringify({ title: 'hi', text: 'msg' });
      const timestamp = String(NOW_MS / 1000);
      const signature = computeInboundHmac({
        secret,
        algorithm: 'sha256',
        encoding: 'hex',
        payloadMode: 'raw-body+ts',
        rawBody: body,
        timestamp,
      });

      const send = () =>
        app.request('/hooks/hmac-zero-dedup', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-signature': signature,
            'x-timestamp': timestamp,
          },
          body,
        });

      expect((await send()).status).toBe(202);
      expect((await send()).status).toBe(401);
    } finally {
      runtime.close();
    }
  });

  it('disables automatic redirects and enforces response body byte limits on outbound calls', async () => {
    expect(buildFetchInit({ method: 'GET' }, null).redirect).toBe('manual');

    let seenRedirect: RequestRedirect | undefined;
    await requestChatCompletion({
      provider: {
        id: 'p1',
        name: 'test',
        baseUrl: 'https://api.example/v1',
        apiKey: 'sk-1',
        model: 'm1',
        responseLanguage: 'zh-CN',
        timeoutMs: 5000,
        priority: 1,
        enabled: true,
        proxyMode: 'direct',
        proxyUrl: null,
        createdAt: new Date(NOW_MS).toISOString(),
        updatedAt: new Date(NOW_MS).toISOString(),
      },
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: (_input, init) => {
        seenRedirect = init?.redirect;
        return Promise.resolve(
          new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      },
    });
    expect(seenRedirect).toBe('manual');

    const oversized = new Response('a'.repeat(128), { status: 200 });
    let err: unknown;
    try {
      await readResponseTextWithLimit(oversized, 64);
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeInstanceOf(BodyTooLargeError);
  });
});
