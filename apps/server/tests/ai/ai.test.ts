import { describe, expect, expectTypeOf, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import { eq } from 'drizzle-orm';
import { aiProviders } from '../../src/db';
import type { AiSafeEvent } from '../../src/redaction/ai-safe-event';
import {
  createTestRuntime,
  qualifyAiProvider,
  seedQualifiedAiProvider,
  TEST_ENCRYPT_KEY,
} from '../testing';
import { extractJsonObject, parseAiPatch, stripMarkdownFence } from '../../src/ai/parsing';
import { runAiPipeline } from '../../src/ai/pipeline';
import { listAiProviders, setAiMasterSwitch, updateAiProvider } from '../../src/ai/providers';
import { requestChatCompletion } from '../../src/ai/openai-client';
import { triageModule, truncateForAi } from '../../src/ai/triage';
import {
  AiHttpError,
  AiParseError,
  AiTimeoutError,
  type AiProviderConfig,
  type ChatMessage,
  type FetchLike,
} from '../../src/ai/types';

const NOW_MS = 1_700_000_000_000;
const SYNTHETIC_KEY = `sk-${'a'.repeat(40)}`;

const providerConfig: AiProviderConfig = {
  id: 'provider-1',
  name: 'Mock provider',
  baseUrl: 'https://ai.test/v1',
  apiKey: 'provider-secret',
  model: 'mock-1',
  responseLanguage: 'zh-CN',
  timeoutMs: 8000,
  priority: 10,
  enabled: true,
  createdAt: '2026-12-11T00:00:00.000Z',
  updatedAt: '2026-12-11T00:00:00.000Z',
};

function chatResponse(content: string, status = 200): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeEvent(content: string): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-ai-1',
    idempotencyKey: 'idem-ai-1',
    sourceType: 'sms',
    sourceKey: 'android-sms',
    occurredAt: '2026-12-11T01:00:00.000Z',
    receivedAt: '2026-12-11T01:00:01.000Z',
    sender: { name: 'Bank', platformId: '13800138000' },
    title: '登录验证',
    content,
    tags: ['sms'],
    metadata: {},
  });
}

function seedProvider(runtime: ReturnType<typeof createTestRuntime>): void {
  seedQualifiedAiProvider(runtime, { timeoutMs: 8000 }, { enableMaster: false, nowMs: NOW_MS });
}

describe('OpenAI-compatible client', () => {
  it('sends a JSON-mode request and returns assistant content', async () => {
    let captured: { url: string; authorization: string; body: Record<string, unknown> } | undefined;
    const fetchImpl: FetchLike = (input, init) => {
      const rawBody = typeof init?.body === 'string' ? init.body : '{}';
      const body = JSON.parse(rawBody) as Record<string, unknown>;
      captured = {
        url: input instanceof Request ? input.url : String(input),
        authorization: new Headers(init?.headers).get('authorization') ?? '',
        body,
      };
      return Promise.resolve(chatResponse('{"ok":true}'));
    };

    const content = await requestChatCompletion({
      provider: providerConfig,
      fetchImpl,
      messages: [{ role: 'user', content: 'ping' }],
    });

    expect(content).toBe('{"ok":true}');
    expect(captured?.url).toBe('https://ai.test/v1/chat/completions');
    expect(captured?.authorization).toBe('Bearer provider-secret');
    expect(captured?.body.model).toBe('mock-1');
    expect(captured?.body.response_format).toEqual({ type: 'json_object' });
  });

  it('aborts hard after the configured timeout', async () => {
    const fetchImpl: FetchLike = (_input, init) => {
      const { promise, reject } = Promise.withResolvers<Response>();
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      return promise;
    };

    const startedAt = Date.now();
    try {
      await requestChatCompletion({
        provider: { ...providerConfig, timeoutMs: 40 },
        fetchImpl,
        messages: [{ role: 'user', content: 'ping' }],
      });
      throw new Error('Expected the client to time out');
    } catch (err) {
      expect(err).toBeInstanceOf(AiTimeoutError);
      expect(Date.now() - startedAt).toBeLessThan(1000);
    }
  });

  it('enforces the timeout while reading a stalled response body', async () => {
    const fetchImpl: FetchLike = (_input, init) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.close());
        },
      });
      return Promise.resolve(
        new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } }),
      );
    };

    const startedAt = Date.now();
    try {
      await requestChatCompletion({
        provider: { ...providerConfig, timeoutMs: 40 },
        fetchImpl,
        messages: [{ role: 'user', content: 'ping' }],
      });
      throw new Error('Expected the client to time out while reading the body');
    } catch (err) {
      expect(err).toBeInstanceOf(AiTimeoutError);
      expect(Date.now() - startedAt).toBeLessThan(1000);
    }
  });

  it('keeps the full budget when the provider withholds headers until the analysis is done', async () => {
    let abortedEarly = false;
    const fetchImpl: FetchLike = (_input, init) => {
      const { promise, resolve } = Promise.withResolvers<Response>();
      init?.signal?.addEventListener('abort', () => {
        abortedEarly = true;
      });
      // Non-streaming upstreams may not send headers until the whole reply is generated.
      setTimeout(() => resolve(chatResponse('{"late":true}')), 150);
      return promise;
    };

    const content = await requestChatCompletion({
      provider: { ...providerConfig, timeoutMs: 5000 },
      fetchImpl,
      messages: [{ role: 'user', content: 'slow analysis' }],
    });

    expect(content).toBe('{"late":true}');
    expect(abortedEarly).toBe(false);
  });

  it('surfaces HTTP failures with the status code', async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(new Response('upstream down', { status: 503 }));
    try {
      await requestChatCompletion({
        provider: providerConfig,
        fetchImpl,
        messages: [{ role: 'user', content: 'ping' }],
      });
      throw new Error('Expected an HTTP error');
    } catch (err) {
      expect(err).toBeInstanceOf(AiHttpError);
      expect((err as AiHttpError).status).toBe(503);
    }
  });
});

describe('tolerant JSON parsing', () => {
  it('strips Markdown fences and extracts embedded JSON objects', () => {
    expect(stripMarkdownFence('```json\n{"ok":true}\n```')).toBe('{"ok":true}');
    expect(extractJsonObject('Sure, here you go:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJsonObject('prefix {"a":2} suffix')).toEqual({ a: 2 });
    expect(() => extractJsonObject('not json')).toThrow(AiParseError);
  });

  it('tolerates string booleans, mixed case urgency, missing fields and string tags', () => {
    const patch = parseAiPatch({
      shouldNotify: 'false',
      urgency: 'HIGH',
      category: '   ',
      summary: 42,
      tags: 'otp, security',
    });
    expect(patch.shouldNotify).toBe(false);
    expect(patch.urgency).toBe('high');
    expect(patch.category).toBe('other');
    expect(patch.summary).toBe('');
    expect(patch.tags).toEqual(['otp', 'security']);

    const fallback = parseAiPatch({});
    expect(fallback.shouldNotify).toBe(true);
    expect(fallback.urgency).toBe('normal');
    expect(fallback.tags).toEqual([]);
    expect(() => parseAiPatch('nope')).toThrow(AiParseError);
  });

  it('keeps a 3200-character head and 800-character tail', () => {
    const text = `${'a'.repeat(4000)}${'b'.repeat(1000)}`;
    const truncated = truncateForAi(text);
    expect(truncated).toHaveLength(4000);
    expect(truncated.startsWith('a'.repeat(3200))).toBe(true);
    expect(truncated.endsWith('b'.repeat(800))).toBe(true);
    expect(truncateForAi('short')).toBe('short');
  });
});

describe('bypass AI pipeline', () => {
  it('sends only HMAC placeholders and restores AI output to exact values', async () => {
    const requests: { url: string; authorization: string; messages: ChatMessage[] }[] = [];
    const fetchImpl: FetchLike = (input, init) => {
      const rawBody = typeof init?.body === 'string' ? init.body : '{"messages":[]}';
      const body = JSON.parse(rawBody) as { messages: ChatMessage[] };
      requests.push({
        url: input instanceof Request ? input.url : String(input),
        authorization: new Headers(init?.headers).get('authorization') ?? '',
        messages: body.messages,
      });
      const userContent = body.messages.at(-1)?.content ?? '';
      const placeholders = [...userContent.matchAll(/\{\{[A-Z][A-Z0-9]*_[a-f0-9]{12,}\}\}/g)].map(
        (match) => match[0],
      );
      return Promise.resolve(
        chatResponse(
          '```json\n' +
            JSON.stringify({
              shouldNotify: true,
              urgency: 'high',
              category: 'security',
              summary: `Detected ${placeholders.join(' and ')}`,
              reason: 'One-time code with an API key',
              tags: ['otp', 'secret'],
            }) +
            '\n```',
        ),
      );
    };

    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      seedProvider(runtime);

      const event = makeEvent(`验证码 482913。api_key=${SYNTHETIC_KEY}`);
      const result = await runtime.analyzeEvent(event);

      expect(result.status).toBe('ok');
      expect(result.externalRequestMade).toBe(true);
      expect(result.aiEnabled).toBe(true);
      expect(result.patch?.summary).toContain('482913');
      expect(result.patch?.summary).toContain(SYNTHETIC_KEY);
      expect(result.patch?.summary).not.toContain('{{OTP_');
      expect(result.patch?.tags).toEqual(['otp', 'secret']);
      expect(result.reports?.some((report) => report.field === 'content')).toBe(true);

      const request = requests[0];
      if (!request) throw new Error('Expected one AI request');
      expect(request.url).toBe('https://ai.test/v1/chat/completions');
      expect(request.authorization).toBe('Bearer provider-secret');
      const outbound = request.messages.at(-1)?.content ?? '';
      expect(outbound).not.toContain('482913');
      expect(outbound).not.toContain(SYNTHETIC_KEY);
      expect(outbound).toContain('{{OTP_');
      expect(outbound).toContain('{{SECRET_');
      expect(request.messages[0]?.content).toContain('Copy placeholders verbatim');
    } finally {
      runtime.close();
    }
  });

  it('restores a redacted confirmation link omitted by the model without leaking it outbound', async () => {
    const confirmUrl = 'http://manager.example.org/account/confirm-email/abc:123:def/';
    const supportUrl = 'https://support.example.org/help';
    const requests: string[] = [];
    const fetchImpl: FetchLike = (_input, init) => {
      requests.push(typeof init?.body === 'string' ? init.body : '');
      return Promise.resolve(
        chatResponse(
          JSON.stringify({
            shouldNotify: true,
            urgency: 'high',
            category: 'verification',
            title: 'Confirm your email',
            summary: 'Please confirm your email address.',
            keyPoints: [],
            actions: [],
            reason: 'confirmation requested',
            tags: ['email'],
          }),
        ),
      );
    };
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      seedProvider(runtime);
      const event = makeEvent(
        `Confirm email address:\n${confirmUrl}\n\nSupport URL: ${supportUrl}`,
      );
      const detector = {
        id: 'test-url-detector',
        detect: (text: string) => {
          const start = text.indexOf(confirmUrl);
          if (start < 0) return [];
          return [
            {
              start,
              end: start + confirmUrl.length,
              type: 'URL' as const,
              value: confirmUrl,
              ruleId: 'test-url',
              ruleKey: 'test-url',
              sortOrder: 0,
            },
          ];
        },
      };

      const result = await runtime.analyzeEvent(event, { detector });

      expect(result.status).toBe('ok');
      expect(result.patch?.summary).toContain(confirmUrl);
      expect(result.patch?.summary).not.toContain(supportUrl);
      expect(result.patch?.summary).not.toContain('{{URL_');
      expect(requests).toHaveLength(1);
      expect(requests[0]).not.toContain(confirmUrl);
      expect(requests[0]).not.toContain('abc:123:def');
      expect(requests[0]).toContain('{{URL_');
      expect(
        result.reports?.some((report) => report.spans.some((span) => span.type === 'URL')),
      ).toBe(true);
    } finally {
      runtime.close();
    }
  });

  it('degrades without dropping the message on timeout, 5xx, invalid JSON and corruption', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      seedProvider(runtime);
      const event = makeEvent('验证码 482913');

      const httpFailure: FetchLike = () => Promise.resolve(new Response('boom', { status: 500 }));
      const httpResult = await runAiPipeline(runtime.db, {
        event,
        encryptKey: TEST_ENCRYPT_KEY,
        fetchImpl: httpFailure,
        now: () => NOW_MS,
      });
      expect(httpResult.status).toBe('http_error');
      expect(httpResult.patch).toBeUndefined();

      const invalidJson: FetchLike = () => Promise.resolve(chatResponse('not-json-at-all'));
      const parseResult = await runAiPipeline(runtime.db, {
        event,
        encryptKey: TEST_ENCRYPT_KEY,
        fetchImpl: invalidJson,
        now: () => NOW_MS,
      });
      expect(parseResult.status).toBe('parse_error');
      expect(parseResult.patch).toBeUndefined();

      const corrupting: FetchLike = () =>
        Promise.resolve(
          chatResponse(
            JSON.stringify({
              shouldNotify: true,
              urgency: 'high',
              category: 'security',
              summary: 'code {{OTP_ffffffffffff}}',
              reason: 'corrupted',
              tags: [],
            }),
          ),
        );
      const corruptResult = await runAiPipeline(runtime.db, {
        event,
        encryptKey: TEST_ENCRYPT_KEY,
        fetchImpl: corrupting,
        now: () => NOW_MS,
      });
      expect(corruptResult.status).toBe('corrupted_placeholder');
      expect(corruptResult.patch).toBeUndefined();
      expect(corruptResult.error).toContain('placeholder');

      const provider = listAiProviders(runtime.db)[0];
      if (!provider) throw new Error('Expected a seeded AI provider');
      updateAiProvider(runtime.db, provider.id, { timeoutMs: 40 }, TEST_ENCRYPT_KEY, NOW_MS);
      qualifyAiProvider(runtime, provider.id, NOW_MS);
      const aborting: FetchLike = (_input, init) => {
        const { promise, reject } = Promise.withResolvers<Response>();
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        return promise;
      };
      const startedAt = Date.now();
      const timeoutResult = await runAiPipeline(runtime.db, {
        event,
        encryptKey: TEST_ENCRYPT_KEY,
        fetchImpl: aborting,
        now: () => NOW_MS,
      });
      expect(timeoutResult.status).toBe('timeout');
      expect(timeoutResult.patch).toBeUndefined();
      expect(Date.now() - startedAt).toBeLessThan(1000);
    } finally {
      runtime.close();
    }
  });

  it('skips redaction and external calls when switched off or fast-pathed', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = () => {
      calls += 1;
      return Promise.resolve(chatResponse('{}'));
    };
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      seedProvider(runtime);
      const event = makeEvent('验证码 482913');

      const offResult = await runAiPipeline(runtime.db, {
        event,
        encryptKey: TEST_ENCRYPT_KEY,
        now: () => NOW_MS,
      });
      expect(offResult.status).toBe('skipped');
      expect(offResult.externalRequestMade).toBe(false);
      expect(offResult.reports).toBeUndefined();

      const forcedOff = await runtime.analyzeEvent(event, { policy: 'force_on' });
      expect(forcedOff.status).toBe('ok');
      expect(forcedOff.aiEnabled).toBe(true);
      expect(calls).toBe(1);

      setAiMasterSwitch(runtime.db, true, NOW_MS);
      const fastPath = await runAiPipeline(runtime.db, {
        event,
        encryptKey: TEST_ENCRYPT_KEY,
        policy: 'skip_fast_path',
        now: () => NOW_MS,
      });
      expect(fastPath.status).toBe('skipped');
      expect(fastPath.externalRequestMade).toBe(false);
      expect(calls).toBe(1);

      const forced = await runAiPipeline(runtime.db, {
        event,
        encryptKey: TEST_ENCRYPT_KEY,
        policy: 'force_on',
        fetchImpl,
        now: () => NOW_MS,
      });
      expect(forced.status).toBe('ok');
      expect(forced.aiEnabled).toBe(true);
      expect(calls).toBe(2);
    } finally {
      runtime.close();
    }
  });

  it('reports no configured provider without making external calls', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      const result = await runAiPipeline(runtime.db, {
        event: makeEvent('验证码 482913'),
        encryptKey: TEST_ENCRYPT_KEY,
        now: () => NOW_MS,
      });
      expect(result.status).toBe('no_provider');
      expect(result.externalRequestMade).toBe(false);
    } finally {
      runtime.close();
    }
  });

  it('degrades when the active provider key cannot be decrypted', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      seedProvider(runtime);
      const provider = listAiProviders(runtime.db)[0];
      if (!provider) throw new Error('Expected a seeded AI provider');
      runtime.db.db
        .update(aiProviders)
        .set({ apiKeyEnc: 'not-a-valid-encrypted-payload' })
        .where(eq(aiProviders.id, provider.id))
        .run();

      const result = await runAiPipeline(runtime.db, {
        event: makeEvent('验证码 482913'),
        encryptKey: TEST_ENCRYPT_KEY,
        now: () => NOW_MS,
      });
      expect(result.status).toBe('provider_error');
      expect(result.patch).toBeUndefined();
      expect(result.externalRequestMade).toBe(false);
      // A node that never received a request keeps its counters at zero.
      expect(listAiProviders(runtime.db)[0]?.stats).toMatchObject({
        analysisCount: 0,
        totalTokens: 0,
        updatedAt: null,
      });
    } finally {
      runtime.close();
    }
  });

  it('requires the branded AiSafeEvent at the AiModule seam', () => {
    expectTypeOf<Parameters<typeof triageModule.run>[0]>().toEqualTypeOf<AiSafeEvent>();
    const raw = makeEvent('验证码 482913');
    expectTypeOf(raw).not.toExtend<AiSafeEvent>();

    const unsafeCall = (): Promise<unknown> =>
      // @ts-expect-error AiModule.run requires the branded AiSafeEvent, not CanonicalEvent
      triageModule.run(raw, {
        provider: providerConfig,
        fetchImpl: fetch,
        now: Date.now,
      });
    void unsafeCall;
  });
});
