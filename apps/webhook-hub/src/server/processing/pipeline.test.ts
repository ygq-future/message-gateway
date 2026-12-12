import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import { createAiProvider, setAiMasterSwitch } from '../ai/providers';
import type { FetchLike } from '../ai/types';
import { runAuditRetentionPass } from '../audit/retention';
import { findEventAudit, listEventAudits, readAuditRawPayload } from '../audit/store';
import { createRoutingRule } from '../routing/store';
import { routingRuleInputSchema, type RoutingRuleInput } from '../routing/types';
import { setAuditRetentionDays } from '../settings';
import { createTestRuntime, seedSource, TEST_ENCRYPT_KEY } from '../testing';

const NOW_MS = 1_700_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SYNTHETIC_KEY = `sk-${'a'.repeat(40)}`;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeEvent(overrides: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-pipeline-1',
    idempotencyKey: 'idem-pipeline-1',
    sourceType: 'sms',
    sourceKey: 'android-sms',
    occurredAt: '2026-12-11T01:00:00.000Z',
    receivedAt: '2026-12-11T01:00:01.000Z',
    sender: { address: '+8613800000000', name: 'Bank' },
    title: 'Login verification',
    content: 'Your verification code is 654321',
    tags: [],
    metadata: {},
    ...overrides,
  });
}

function seedSourceWith(runtime: ReturnType<typeof createTestRuntime>, overrides: object = {}) {
  return seedSource(runtime, {
    key: 'android-sms',
    name: 'Android SMS',
    sourceType: 'sms',
    auth: { type: 'none' },
    trustedInternal: true,
    adapter: { type: 'generic_json', mapping: { contentPath: 'text' } },
    ...overrides,
  });
}

function seedRule(
  runtime: ReturnType<typeof createTestRuntime>,
  overrides: Partial<RoutingRuleInput> = {},
) {
  return createRoutingRule(
    runtime.db,
    routingRuleInputSchema.parse({
      name: 'Alert route',
      targetChannelAlias: 'alerts',
      messageTemplate: '{{event.title}}\n\n{{event.content}}',
      ...overrides,
    }),
    NOW_MS,
  );
}

function seedAi(runtime: ReturnType<typeof createTestRuntime>) {
  createAiProvider(
    runtime.db,
    {
      name: 'Mock provider',
      baseUrl: 'https://ai.test/v1',
      model: 'mock-1',
      apiKey: 'provider-secret',
      timeoutMs: 2000,
      priority: 10,
      enabled: true,
    },
    TEST_ENCRYPT_KEY,
    NOW_MS,
  );
  setAiMasterSwitch(runtime.db, true, NOW_MS);
}

interface Harness {
  fetchImpl: FetchLike;
  dispatchCalls: Array<Record<string, unknown>>;
  aiCalls: Array<Record<string, unknown>>;
}

function createHarness(options?: {
  aiContent?: (text: string) => string;
  aiStatus?: number;
}): Harness {
  const dispatchCalls: Array<Record<string, unknown>> = [];
  const aiCalls: Array<Record<string, unknown>> = [];
  const fetchImpl: FetchLike = (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.endsWith('/chat/completions')) {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        messages: Array<{ content: string }>;
      };
      aiCalls.push(body);
      if (options?.aiStatus && options.aiStatus >= 400) {
        return Promise.resolve(new Response('provider failure', { status: options.aiStatus }));
      }
      const userPayload = JSON.parse(body.messages[1]?.content ?? '{}') as { text?: string };
      const content = options?.aiContent?.(userPayload.text ?? '') ?? '{"shouldNotify":true}';
      return Promise.resolve(
        jsonResponse({
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
        }),
      );
    }
    if (url.endsWith('/internal/v1/dispatch')) {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
        string,
        unknown
      >;
      dispatchCalls.push(body);
      return Promise.resolve(
        jsonResponse(
          {
            ok: true,
            dispatchId: body.dispatchId,
            channelAlias: body.channelAlias,
            acceptedCount: 1,
            deduplicatedCount: 0,
            deliveries: [],
          },
          202,
        ),
      );
    }
    return Promise.resolve(new Response('not found', { status: 404 }));
  };
  return { fetchImpl, dispatchCalls, aiCalls };
}

async function process(runtime: ReturnType<typeof createTestRuntime>, event: CanonicalEvent) {
  return runtime.processEvent(event, {
    origin: 'hook',
    sourceKey: event.sourceKey,
    receivedAt: event.receivedAt,
    rawBody: Buffer.from(JSON.stringify({ text: event.content }), 'utf8'),
    contentType: 'application/json',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer inbound-raw-token',
    },
  });
}

describe('hub event processor', () => {
  it('records AI suppression and never calls the Chat Gateway', async () => {
    const harness = createHarness({
      aiContent: () =>
        JSON.stringify({
          shouldNotify: false,
          urgency: 'low',
          category: 'noise',
          summary: 'Promotion',
          reason: 'marketing',
          tags: [],
        }),
    });
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl: harness.fetchImpl });
    try {
      seedSourceWith(runtime);
      seedRule(runtime);
      seedAi(runtime);

      const result = await process(runtime, makeEvent());

      expect(result.status).toBe('suppressed');
      expect(harness.dispatchCalls).toHaveLength(0);
      const audit = findEventAudit(runtime.db, result.auditId);
      expect(audit?.status).toBe('suppressed');
      expect(audit?.routing.suppressed).toBe(true);
      expect(audit?.routing.suppressionReason).toBe('ai_should_notify_false');
      expect(audit?.ai.tokenUsage?.totalTokens).toBe(20);
    } finally {
      runtime.close();
    }
  });

  it('bypasses AI for fast-path OTP rules and dispatches the original payload', async () => {
    const harness = createHarness();
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl: harness.fetchImpl });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, {
        aiPolicy: 'skip_fast_path',
        conditions: {
          content: { mode: 'regex', value: 'verification\\s+code', caseSensitive: false },
        },
      });

      const result = await process(runtime, makeEvent());

      expect(result.status).toBe('dispatched');
      expect(result.aiStatus).toBe('skipped');
      expect(harness.aiCalls).toHaveLength(0);
      expect(harness.dispatchCalls).toHaveLength(1);
      expect(String(harness.dispatchCalls[0]?.content)).toContain('654321');
    } finally {
      runtime.close();
    }
  });

  it('restores locally for dispatch while audit rows keep only placeholders', async () => {
    const harness = createHarness({
      aiContent: (text) => {
        const otp = /{{OTP_[a-f0-9]+}}/.exec(text)?.[0] ?? 'code';
        const secret = /{{SECRET_[a-f0-9]+}}/.exec(text)?.[0] ?? 'secret';
        return JSON.stringify({
          shouldNotify: true,
          urgency: 'high',
          category: 'otp',
          summary: `Verification ${otp} key ${secret}`,
          reason: 'time-sensitive',
          tags: [],
        });
      },
    });
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl: harness.fetchImpl });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { messageTemplate: '{{ai.summary}}' });
      seedAi(runtime);

      const event = makeEvent({
        content: `Your verification code is 654321 and key ${SYNTHETIC_KEY}`,
      });
      const result = await process(runtime, event);

      expect(result.status).toBe('dispatched');
      expect(harness.dispatchCalls).toHaveLength(1);
      const pushed = String(harness.dispatchCalls[0]?.content);
      expect(pushed).toContain('654321');
      expect(pushed).toContain(SYNTHETIC_KEY);

      const audit = findEventAudit(runtime.db, result.auditId);
      expect(audit).toBeDefined();
      const persisted = JSON.stringify(audit);
      expect(persisted).not.toContain('654321');
      expect(persisted).not.toContain(SYNTHETIC_KEY);
      expect(audit?.ai.output?.summary).toContain('{{OTP_');
      expect(audit?.ingress.headers.authorization).toBe('[redacted]');
      expect(audit?.ai.output?.summary).not.toContain('654321');
    } finally {
      runtime.close();
    }
  });

  it('drops AI-failed routes that request drop and forwards the original otherwise', async () => {
    const dropHarness = createHarness({ aiStatus: 500 });
    const dropRuntime = createTestRuntime({ now: () => NOW_MS, fetchImpl: dropHarness.fetchImpl });
    try {
      seedSourceWith(dropRuntime);
      seedRule(dropRuntime, { aiFailureFallback: 'drop' });
      seedAi(dropRuntime);

      const dropped = await process(dropRuntime, makeEvent());
      expect(dropped.status).toBe('dropped');
      expect(dropped.aiStatus).toBe('http_error');
      expect(dropHarness.dispatchCalls).toHaveLength(0);
    } finally {
      dropRuntime.close();
    }

    const forwardHarness = createHarness({ aiStatus: 500 });
    const forwardRuntime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: forwardHarness.fetchImpl,
    });
    try {
      seedSourceWith(forwardRuntime);
      seedRule(forwardRuntime, { aiFailureFallback: 'forward_original' });
      seedAi(forwardRuntime);

      const forwarded = await process(forwardRuntime, makeEvent());
      expect(forwarded.status).toBe('dispatched');
      expect(forwardHarness.dispatchCalls).toHaveLength(1);
      expect(String(forwardHarness.dispatchCalls[0]?.content)).toContain('654321');
      const audit = findEventAudit(forwardRuntime.db, forwarded.auditId);
      expect(audit?.ai.fallbackApplied).toBe(true);
    } finally {
      forwardRuntime.close();
    }
  });

  it('prunes expired raw payloads before deleting expired audits', async () => {
    const harness = createHarness();
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl: harness.fetchImpl });
    try {
      seedSourceWith(runtime, { retainRawPayload: true, rawRetentionDays: 7 });
      seedRule(runtime, { aiPolicy: 'skip_fast_path' });

      const result = await process(runtime, makeEvent());
      const created = listEventAudits(runtime.db, { limit: 10, offset: 0 });
      expect(created.items[0]?.hasRawPayload).toBe(true);
      expect(readAuditRawPayload(runtime.db, result.auditId, TEST_ENCRYPT_KEY)).toBeDefined();

      const afterRawExpiry = runAuditRetentionPass(runtime.db, NOW_MS + 8 * DAY_MS);
      expect(afterRawExpiry.deleted).toBe(0);
      expect(afterRawExpiry.rawPayloadsCleared).toBe(1);
      expect(findEventAudit(runtime.db, result.auditId)?.hasRawPayload).toBe(false);

      setAuditRetentionDays(runtime.db, 7, NOW_MS);
      const afterRetention = runAuditRetentionPass(runtime.db, NOW_MS + 8 * DAY_MS);
      expect(afterRetention.deleted).toBe(1);
      expect(findEventAudit(runtime.db, result.auditId)).toBeUndefined();
    } finally {
      runtime.close();
    }
  });
});
