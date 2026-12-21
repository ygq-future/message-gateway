import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema } from '@mg/shared';
import { eq } from 'drizzle-orm';
import { loadAiProviderConfig, setAiMasterSwitch } from '../../src/ai/providers';
import { aiProviders } from '../../src/db';
import {
  adminCookieHeader,
  createTestAdminApp,
  createTestRuntime,
  qualifyAiProvider,
  readProxyFromInit,
  seedQualifiedAiProvider,
  TEST_ENCRYPT_KEY,
} from '../testing';
import type { FetchLike } from '../../src/ai/types';

const NOW_MS = 1_700_000_000_000;

interface ProviderEnvelope {
  provider: {
    id: string;
    name: string;
    baseUrl: string;
    enabled: boolean;
    hasApiKey: boolean;
  };
}

interface ProviderListEnvelope {
  providers: ProviderEnvelope['provider'][];
}

interface SettingsEnvelope {
  enabled: boolean;
}

interface TestEnvelope {
  ok: boolean;
  status: string;
  latencyMs: number;
  error?: string;
}

function adminHeaders(): Record<string, string> {
  return {
    'content-type': 'application/json',
    cookie: adminCookieHeader(NOW_MS),
  };
}

function chatResponse(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('AI admin API', () => {
  it('toggles the global master switch and defaults to OFF, gating enablement on a qualified node', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const initial = await app.request('/api/ai/settings', { headers: adminHeaders() });
      expect(initial.status).toBe(200);
      expect(((await initial.json()) as SettingsEnvelope).enabled).toBe(false);

      const blocked = await app.request('/api/ai/settings', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ enabled: true }),
      });
      expect(blocked.status).toBe(409);

      seedQualifiedAiProvider(runtime, {}, { enableMaster: false, nowMs: NOW_MS });

      const enable = await app.request('/api/ai/settings', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ enabled: true }),
      });
      expect(enable.status).toBe(200);
      expect(((await enable.json()) as SettingsEnvelope).enabled).toBe(true);

      const updated = await app.request('/api/ai/settings', { headers: adminHeaders() });
      expect(((await updated.json()) as SettingsEnvelope).enabled).toBe(true);
    } finally {
      runtime.close();
    }
  });

  it('stores provider keys encrypted, hides them in responses and preserves blank updates', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const createRes = await app.request('/api/ai/providers', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          name: 'Primary',
          baseUrl: 'https://ai.test/v1',
          model: 'mock-1',
          apiKey: 'plain-provider-key',
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as ProviderEnvelope;
      expect(created.provider.hasApiKey).toBe(true);
      expect(JSON.stringify(created)).not.toContain('plain-provider-key');
      expect(JSON.stringify(created)).not.toContain('apiKeyEnc');

      const row = runtime.db.db
        .select()
        .from(aiProviders)
        .where(eq(aiProviders.id, created.provider.id))
        .get();
      expect(row?.apiKeyEnc).not.toBe('plain-provider-key');
      expect(loadAiProviderConfig(runtime.db, created.provider.id, TEST_ENCRYPT_KEY)?.apiKey).toBe(
        'plain-provider-key',
      );

      const listRes = await app.request('/api/ai/providers', { headers: adminHeaders() });
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as ProviderListEnvelope;
      expect(list.providers).toHaveLength(1);
      expect(JSON.stringify(list)).not.toContain('plain-provider-key');

      const patchRes = await app.request(`/api/ai/providers/${created.provider.id}`, {
        method: 'PATCH',
        headers: adminHeaders(),
        body: JSON.stringify({ name: 'Renamed', apiKey: '' }),
      });
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as ProviderEnvelope;
      expect(patched.provider.name).toBe('Renamed');
      expect(loadAiProviderConfig(runtime.db, created.provider.id, TEST_ENCRYPT_KEY)?.apiKey).toBe(
        'plain-provider-key',
      );
    } finally {
      runtime.close();
    }
  });

  it('runs a JSON connectivity probe and reports provider failures', async () => {
    let mode: 'ok' | 'http_error' = 'ok';
    const requests: { url: string; authorization: string }[] = [];
    const fetchImpl: FetchLike = (input, init) => {
      requests.push({
        url: input instanceof Request ? input.url : String(input),
        authorization: new Headers(init?.headers).get('authorization') ?? '',
      });
      if (mode === 'http_error') return Promise.resolve(new Response('down', { status: 500 }));
      return Promise.resolve(chatResponse('{"probe":"ok"}'));
    };

    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      const app = createTestAdminApp(runtime);
      const createRes = await app.request('/api/ai/providers', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          name: 'Probe',
          baseUrl: 'https://ai.test/v1',
          model: 'mock-1',
          apiKey: 'probe-key',
        }),
      });
      const created = (await createRes.json()) as ProviderEnvelope;

      const okRes = await app.request(`/api/ai/providers/${created.provider.id}/test`, {
        method: 'POST',
        headers: adminHeaders(),
      });
      expect(okRes.status).toBe(200);
      expect(((await okRes.json()) as TestEnvelope).ok).toBe(true);
      expect(requests[0]?.url).toBe('https://ai.test/v1/chat/completions');
      expect(requests[0]?.authorization).toBe('Bearer probe-key');

      mode = 'http_error';
      const failRes = await app.request(`/api/ai/providers/${created.provider.id}/test`, {
        method: 'POST',
        headers: adminHeaders(),
      });
      expect(failRes.status).toBe(200);
      const failure = (await failRes.json()) as TestEnvelope;
      expect(failure.ok).toBe(false);
      expect(failure.status).toBe('http_error');

      const missing = await app.request('/api/ai/providers/missing/test', {
        method: 'POST',
        headers: adminHeaders(),
      });
      expect(missing.status).toBe(404);
    } finally {
      runtime.close();
    }
  });

  it('lists provider models with the stored key and supports unsaved drafts', async () => {
    const requests: { url: string; method: string; authorization: string }[] = [];
    const fetchImpl: FetchLike = (input, init) => {
      requests.push({
        url: input instanceof Request ? input.url : String(input),
        method: init?.method ?? 'GET',
        authorization: new Headers(init?.headers).get('authorization') ?? '',
      });
      return Promise.resolve(
        new Response(JSON.stringify({ data: [{ id: 'zeta-1' }, 'alpha-2', 'alpha-2'] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    };

    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      const app = createTestAdminApp(runtime);
      const createRes = await app.request('/api/ai/providers', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          name: 'Catalogue',
          baseUrl: 'https://ai.test/v1',
          model: 'mock-1',
          apiKey: 'stored-key',
        }),
      });
      const created = (await createRes.json()) as ProviderEnvelope;

      const stored = await app.request('/api/ai/models', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ providerId: created.provider.id }),
      });
      expect(stored.status).toBe(200);
      const storedPayload = (await stored.json()) as { ok: boolean; models: string[] };
      expect(storedPayload.ok).toBe(true);
      expect(storedPayload.models).toEqual(['alpha-2', 'zeta-1']);
      expect(requests[0]?.url).toBe('https://ai.test/v1/models');
      expect(requests[0]?.method).toBe('GET');
      expect(requests[0]?.authorization).toBe('Bearer stored-key');

      const draft = await app.request('/api/ai/models', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ baseUrl: 'https://draft.test/v1/', apiKey: 'draft-key' }),
      });
      expect(draft.status).toBe(200);
      expect(requests[1]?.url).toBe('https://draft.test/v1/models');
      expect(requests[1]?.authorization).toBe('Bearer draft-key');

      const missingBase = await app.request('/api/ai/models', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({}),
      });
      expect(missingBase.status).toBe(400);

      const missingProvider = await app.request('/api/ai/models', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ providerId: 'missing' }),
      });
      expect(missingProvider.status).toBe(404);
    } finally {
      runtime.close();
    }
  });

  it('routes external AI probes through the global proxy and keeps loopback providers direct', async () => {
    const proxy = 'http://127.0.0.1:7890';
    const requests: { url: string; proxy?: string }[] = [];
    const fetchImpl: FetchLike = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      requests.push({ url, proxy: readProxyFromInit(init) });
      if (url.endsWith('/models')) {
        return Promise.resolve(
          new Response(JSON.stringify({ data: [{ id: 'm1' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(chatResponse('{"probe":"ok"}'));
    };

    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      const app = createTestAdminApp(runtime);
      const saved = await app.request('/api/settings', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ defaultProxyUrl: proxy }),
      });
      expect(saved.status).toBe(200);

      const external = (await (
        await app.request('/api/ai/providers', {
          method: 'POST',
          headers: adminHeaders(),
          body: JSON.stringify({
            name: 'External',
            baseUrl: 'https://ai.test/v1',
            model: 'mock-1',
            apiKey: 'key',
          }),
        })
      ).json()) as ProviderEnvelope;

      await app.request(`/api/ai/providers/${external.provider.id}/test`, {
        method: 'POST',
        headers: adminHeaders(),
      });
      expect(requests[0]?.proxy).toBe(proxy);

      const models = await app.request('/api/ai/models', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ baseUrl: 'https://ai.test/v1' }),
      });
      expect(models.status).toBe(200);
      expect(requests[1]?.url).toBe('https://ai.test/v1/models');
      expect(requests[1]?.proxy).toBe(proxy);

      const local = (await (
        await app.request('/api/ai/providers', {
          method: 'POST',
          headers: adminHeaders(),
          body: JSON.stringify({
            name: 'Local',
            baseUrl: 'http://127.0.0.1:11434/v1',
            model: 'mock-1',
            apiKey: 'key',
          }),
        })
      ).json()) as ProviderEnvelope;

      await app.request(`/api/ai/providers/${local.provider.id}/test`, {
        method: 'POST',
        headers: adminHeaders(),
      });
      expect(requests[2]?.url).toBe('http://127.0.0.1:11434/v1/chat/completions');
      expect(requests[2]?.proxy).toBeUndefined();

      for (const [proxyMode, expected] of [
        ['custom', 'http://custom:7891'],
        ['direct', undefined],
        ['inherit', proxy],
      ] as const) {
        const changed = await app.request(`/api/ai/providers/${external.provider.id}`, {
          method: 'PATCH',
          headers: adminHeaders(),
          body: JSON.stringify({ proxyMode, proxyUrl: proxyMode === 'custom' ? expected : null }),
        });
        expect(changed.status).toBe(200);
        const count = requests.length;
        await app.request(`/api/ai/providers/${external.provider.id}/test`, {
          method: 'POST',
          headers: adminHeaders(),
        });
        await app.request('/api/ai/models', {
          method: 'POST',
          headers: adminHeaders(),
          body: JSON.stringify({ providerId: external.provider.id }),
        });
        expect(requests.slice(count).map((request) => request.proxy)).toEqual([expected, expected]);
      }
    } finally {
      runtime.close();
    }
  });

  it('validates payloads and deletes providers idempotently', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);

      const invalid = await app.request('/api/ai/providers', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          name: 'Bad',
          baseUrl: 'ftp://ai.test',
          model: 'mock',
          apiKey: 'key',
        }),
      });
      expect(invalid.status).toBe(400);

      const createRes = await app.request('/api/ai/providers', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          name: 'Delete me',
          baseUrl: 'https://ai.test/v1',
          model: 'mock',
          apiKey: 'key',
        }),
      });
      const created = (await createRes.json()) as ProviderEnvelope;

      const deleteRes = await app.request(`/api/ai/providers/${created.provider.id}`, {
        method: 'DELETE',
        headers: adminHeaders(),
      });
      expect(deleteRes.status).toBe(200);

      const missing = await app.request(`/api/ai/providers/${created.provider.id}`, {
        method: 'DELETE',
        headers: adminHeaders(),
      });
      expect(missing.status).toBe(404);
    } finally {
      runtime.close();
    }
  });
});

describe('AI provider language and timeout contract', () => {
  interface ProviderDetailEnvelope {
    provider: {
      id: string;
      responseLanguage: string;
      timeoutMs: number;
    };
  }

  it('defaults to Simplified Chinese and preserves custom response timeouts', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const autoRes = await app.request('/api/ai/providers', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          name: 'Auto',
          baseUrl: 'https://ai.test/v1',
          model: 'mock-1',
          apiKey: 'key',
        }),
      });
      expect(autoRes.status).toBe(201);
      const auto = (await autoRes.json()) as ProviderDetailEnvelope;
      expect(auto.provider.responseLanguage).toBe('zh-CN');
      expect(auto.provider.timeoutMs).toBe(60_000);

      const manualRes = await app.request('/api/ai/providers', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          name: 'Manual',
          baseUrl: 'https://ai.test/v1',
          model: 'mock-1',
          apiKey: 'key',
          timeoutMs: 120_000,
        }),
      });
      const manual = (await manualRes.json()) as ProviderDetailEnvelope;
      expect(manual.provider.timeoutMs).toBe(120_000);

      const customLanguage = await app.request(`/api/ai/providers/${manual.provider.id}`, {
        method: 'PATCH',
        headers: adminHeaders(),
        body: JSON.stringify({ responseLanguage: 'Use French only.' }),
      });
      expect(customLanguage.status).toBe(200);
      const patched = (await customLanguage.json()) as ProviderDetailEnvelope;
      expect(patched.provider.responseLanguage).toBe('Use French only.');
      expect(patched.provider.timeoutMs).toBe(120_000);

      const tooLong = await app.request(`/api/ai/providers/${manual.provider.id}`, {
        method: 'PATCH',
        headers: adminHeaders(),
        body: JSON.stringify({ timeoutMs: 1_000_000 }),
      });
      expect(tooLong.status).toBe(400);

      const badLanguage = await app.request(`/api/ai/providers/${manual.provider.id}`, {
        method: 'PATCH',
        headers: adminHeaders(),
        body: JSON.stringify({ responseLanguage: '   ' }),
      });
      expect(badLanguage.status).toBe(400);
    } finally {
      runtime.close();
    }
  });

  it('advertises the 15s probe deadline and keeps probes independent of a 900s node budget', async () => {
    let abortedWith: AbortSignal | undefined;
    const fetchImpl: FetchLike = (_input, init) => {
      abortedWith = init?.signal ?? undefined;
      return Promise.resolve(new Response('nope', { status: 403 }));
    };
    const runtime = createTestRuntime({ now: () => Date.now(), fetchImpl });
    const liveHeaders = () => ({
      'content-type': 'application/json',
      cookie: adminCookieHeader(Date.now()),
    });
    try {
      const app = createTestAdminApp(runtime);
      const settings = await app.request('/api/ai/settings', { headers: liveHeaders() });
      expect(await settings.json()).toMatchObject({ probeTimeoutMs: 15_000 });
      const createRes = await app.request('/api/ai/providers', {
        method: 'POST',
        headers: liveHeaders(),
        body: JSON.stringify({
          name: 'Slow',
          baseUrl: 'https://ai.test/v1',
          model: 'mock-1',
          apiKey: 'key',
          timeoutMs: 900_000,
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as ProviderEnvelope;

      const startedAt = Date.now();
      const probe = await app.request(`/api/ai/providers/${created.provider.id}/test`, {
        method: 'POST',
        headers: liveHeaders(),
      });
      const body = (await probe.json()) as TestEnvelope;
      expect(body.ok).toBe(false);
      expect(body.status).toBe('http_error');
      expect(body.error).toContain('403');
      expect(body.error).toContain('API key');
      // The node's own 900s budget never delays an interactive probe.
      expect(Date.now() - startedAt).toBeLessThan(5000);
      expect(abortedWith).toBeDefined();
    } finally {
      runtime.close();
    }
  });
});

describe('AI node lifetime stats API', () => {
  interface StatsEnvelope {
    providers: Array<{
      id: string;
      name: string;
      stats: {
        analysisCount: number;
        successCount: number;
        failureCount: number;
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        updatedAt: string | null;
      };
    }>;
  }

  it('exposes per-node analysis counts and token totals after a real pipeline call', async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"shouldNotify":true,"summary":"ok"}' } }],
            usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      const app = createTestAdminApp(runtime);
      const headers = adminHeaders();
      const created = (await (
        await app.request('/api/ai/providers', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name: 'Primary',
            baseUrl: 'https://ai.test/v1',
            model: 'mock-1',
            apiKey: 'primary-key',
            priority: 10,
          }),
        })
      ).json()) as ProviderEnvelope;
      qualifyAiProvider(runtime, created.provider.id, NOW_MS);
      setAiMasterSwitch(runtime.db, true, NOW_MS);

      const result = await runtime.analyzeEvent(
        canonicalEventSchema.parse({
          schemaVersion: 1,
          eventId: 'evt-stats-1',
          idempotencyKey: 'idem-stats-1',
          sourceType: 'sms',
          sourceKey: 'android-sms',
          occurredAt: '2026-12-11T01:00:00.000Z',
          receivedAt: '2026-12-11T01:00:01.000Z',
          sender: {},
          title: 'Login',
          content: '验证码 482913',
          tags: [],
          metadata: {},
        }),
      );
      expect(result.status).toBe('ok');

      const list = (await (
        await app.request('/api/ai/providers', { headers })
      ).json()) as StatsEnvelope;
      expect(list.providers[0]?.id).toBe(created.provider.id);
      expect(list.providers[0]?.stats).toEqual({
        analysisCount: 1,
        successCount: 1,
        failureCount: 0,
        promptTokens: 40,
        completionTokens: 10,
        totalTokens: 50,
        updatedAt: new Date(NOW_MS).toISOString(),
      });
    } finally {
      runtime.close();
    }
  });

  it('counts a failed node request as an attempt without inventing tokens', async () => {
    const fetchImpl: FetchLike = () => Promise.resolve(new Response('down', { status: 503 }));
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      const app = createTestAdminApp(runtime);
      const headers = adminHeaders();
      const created = (await (
        await app.request('/api/ai/providers', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name: 'Broken',
            baseUrl: 'https://ai.test/v1',
            model: 'mock-1',
            apiKey: 'key',
          }),
        })
      ).json()) as ProviderEnvelope;
      qualifyAiProvider(runtime, created.provider.id, NOW_MS);
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      const result = await runtime.analyzeEvent(
        canonicalEventSchema.parse({
          schemaVersion: 1,
          eventId: 'evt-stats-2',
          idempotencyKey: 'idem-stats-2',
          sourceType: 'sms',
          sourceKey: 'android-sms',
          occurredAt: '2026-12-11T01:00:00.000Z',
          receivedAt: '2026-12-11T01:00:01.000Z',
          sender: {},
          title: 'Login',
          content: '验证码 482913',
          tags: [],
          metadata: {},
        }),
      );
      expect(result.status).toBe('http_error');

      const list = (await (
        await app.request('/api/ai/providers', { headers })
      ).json()) as StatsEnvelope;
      expect(list.providers[0]?.stats).toMatchObject({
        analysisCount: 1,
        successCount: 0,
        failureCount: 1,
        totalTokens: 0,
      });
    } finally {
      runtime.close();
    }
  });
});
