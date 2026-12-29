import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import { listAiProviders, setAiPolicy } from '../../src/ai/providers';
import type { FetchLike } from '../../src/ai/types';
import type { ChatGatewayPort } from '../../src/runtime';
import { runAuditRetentionPass } from '../../src/audit/retention';
import { findEventAudit, listEventAudits, readAuditRawPayload } from '../../src/audit/store';
import { createRoutingRule } from '../../src/routing/store';
import { routingRuleInputSchema, type RoutingRuleInput } from '../../src/routing/types';
import { setMessageRetentionDays } from '../../src/settings';
import type { DetectedSpan, RedactionDetector } from '../../src/redaction/types';
import {
  createFakeChatGatewayPort,
  createTestRuntime,
  FakeGuardController,
  seedQualifiedAiProvider,
  seedSource,
  TEST_ENCRYPT_KEY,
} from '../testing';

const NOW_MS = 1_700_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SYNTHETIC_KEY = `sk-${'a'.repeat(40)}`;
const PERSON = '张伟';
const HOME_ADDRESS = '北京市朝阳区建国路88号';

function contextualSpans(text: string): DetectedSpan[] {
  const spans: DetectedSpan[] = [];
  for (const [needle, type] of [
    [PERSON, 'NAME'],
    [HOME_ADDRESS, 'ADDRESS'],
  ] as const) {
    const start = text.indexOf(needle);
    if (start === -1) continue;
    spans.push({
      start,
      end: start + needle.length,
      type,
      value: needle,
      ruleId: `guard-${type}`,
      ruleKey: `astrlink:${type}`,
      sortOrder: 1000,
    });
  }
  return spans;
}

class ContextualGuardDetector implements RedactionDetector {
  readonly id = 'astrlink-guard';
  detect(text: string): Promise<DetectedSpan[]> {
    return Promise.resolve(contextualSpans(text));
  }
}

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
      ...(overrides.aiPolicy === 'skip_fast_path' || overrides.mode === 'direct'
        ? {}
        : { mode: 'ai_organize', aiPolicy: 'force_on' }),
      messageTemplate: '{{event.title}}\n\n{{event.content}}',
      ...overrides,
    }),
    NOW_MS,
  );
}

function seedAi(runtime: ReturnType<typeof createTestRuntime>) {
  seedQualifiedAiProvider(runtime, { timeoutMs: 2000 }, { enableMaster: true, nowMs: NOW_MS });
}

interface Harness {
  fetchImpl: FetchLike;
  gateway: ChatGatewayPort;
  dispatchCalls: Array<Record<string, unknown>>;
  aiCalls: Array<Record<string, unknown>>;
}

function createHarness(options?: {
  aiContent?: (text: string) => string;
  aiStatus?: number;
}): Harness {
  const dispatchCalls: Array<Record<string, unknown>> = [];
  const aiCalls: Array<Record<string, unknown>> = [];
  const gateway = createFakeChatGatewayPort({
    dispatch: (request) => {
      dispatchCalls.push(request);
      return {
        ok: true,
        dispatchId: request.dispatchId,
        channelAlias: request.channelAlias,
        acceptedCount: 1,
        deduplicatedCount: 0,
        deliveries: [],
      };
    },
  });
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
    return Promise.resolve(new Response('not found', { status: 404 }));
  };
  return { fetchImpl, gateway, dispatchCalls, aiCalls };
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
  it('organizes internal mail and keeps originals out of the AI request', async () => {
    const harness = createHarness({
      aiContent: (text) => {
        const otp = /{{OTP_[a-f0-9]+}}/.exec(text)?.[0];
        return JSON.stringify({
          shouldNotify: false,
          urgency: 'high',
          category: 'security',
          title: '安全提醒',
          summary: '请确认本次登录',
          keyPoints: [`验证码 ${otp}`],
          actions: ['检查设备列表'],
          reason: 'internal decision',
        });
      },
    });
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
    try {
      seedAi(runtime);
      createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'Mail',
          targetChannelAlias: 'alerts',
          mode: 'ai_organize',
          aiPolicy: 'force_on',
        }),
        NOW_MS,
      );
      const event = makeEvent({
        sourceType: 'email',
        sourceKey: 'inbox',
        sender: { name: 'Example Bank', address: 'alerts@example.com' },
        metadata: { accountId: 'mailbox-work', accountName: '工作邮箱' },
      });
      const result = await runtime.processEvent(event, {
        origin: 'internal',
        sourceKey: event.sourceKey,
        receivedAt: event.receivedAt,
      });
      expect(result.status).toBe('dispatched');
      expect(harness.aiCalls).toHaveLength(1);
      const request = JSON.stringify(harness.aiCalls[0]);
      expect(request).not.toContain('654321');
      expect(request).not.toContain('alerts@example.com');
      const message = String(harness.dispatchCalls[0]?.content);
      for (const value of [
        '请确认本次登录',
        '654321',
        '检查设备列表',
        'alerts@example.com',
        '工作邮箱',
      ]) {
        expect(message).toContain(value);
      }
      expect(message).not.toContain('internal decision');
      expect(message).not.toContain('Your verification code');
      expect(message).not.toContain('{{OTP_');
      const audit = findEventAudit(runtime.db, result.auditId);
      expect(audit?.ai.output?.summary).toBe('请确认本次登录\n654321');
      expect(audit?.normalized.event.content).toContain('654321');
      expect(JSON.stringify(harness.aiCalls)).not.toContain('654321');
    } finally {
      runtime.close();
    }
  });

  it('records pipeline timing trace and Chat AI breakdown on the audit record', async () => {
    const harness = createHarness({
      aiContent: () =>
        JSON.stringify({
          shouldNotify: true,
          urgency: 'normal',
          category: 'other',
          summary: 'ok',
          reason: 'ok',
          tags: [],
        }),
    });
    let clock = NOW_MS;
    const runtime = createTestRuntime({
      now: () => {
        clock += 5;
        return clock;
      },
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { mode: 'ai_organize', aiPolicy: 'force_on' });
      seedAi(runtime);
      const event = makeEvent();
      const outboxEnqueuedAt = new Date(NOW_MS - 50).toISOString();
      const result = await runtime.processEvent(event, {
        origin: 'hook',
        sourceKey: event.sourceKey,
        receivedAt: event.receivedAt,
        outboxEnqueuedAt,
      });
      const audit = findEventAudit(runtime.db, result.auditId);
      expect(audit?.ingress.trace?.outboxEnqueuedAt).toBe(outboxEnqueuedAt);
      expect(audit?.ingress.trace?.outboxWaitMs).toBeGreaterThanOrEqual(50);
      expect(audit?.ingress.trace?.pipelineDurationMs).toBeGreaterThan(0);
      expect(audit?.ingress.trace?.preProcessMs).toBeGreaterThan(0);
      expect(audit?.ingress.trace?.routingMs).toBeGreaterThan(0);
      expect(audit?.ingress.trace?.dispatchMs).toBeGreaterThan(0);
      expect(audit?.ingress.trace?.hubStartedAt).toBeTruthy();
      expect(audit?.ingress.trace?.hubFinishedAt).toBeTruthy();
      expect(audit?.ai.startedAt).toBeTruthy();
      expect(audit?.ai.finishedAt).toBeTruthy();
      expect(audit?.ai.redactionMs).toBeGreaterThan(0);
      expect(audit?.ai.apiLatencyMs).toBeGreaterThan(0);
      expect(audit?.ai.restoreMs).toBeGreaterThan(0);
      expect(audit?.ai.providerName).toBeTruthy();
      expect(audit?.ai.model).toBeTruthy();
      expect(audit?.ai.attempts).toHaveLength(1);
      expect(audit?.ai.attempts?.[0]?.status).toBe('ok');
    } finally {
      runtime.close();
    }
  });

  it('suppresses a low urgency notification even when the model recommends delivery', async () => {
    const harness = createHarness({ aiContent: () => '{"shouldNotify":true,"urgency":"low"}' });
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { mode: 'ai_filter' });
      seedAi(runtime);
      const result = await process(runtime, makeEvent());
      expect(result.status).toBe('ai_urgency_filtered');
      expect(harness.dispatchCalls).toHaveLength(0);
      expect(findEventAudit(runtime.db, result.auditId)?.routing.suppressionReason).toBe(
        'ai_urgency_filtered',
      );
    } finally {
      runtime.close();
    }
  });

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
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
    try {
      seedSourceWith(runtime);
      // Only an explicit AI-filter rule may let the model silence a message.
      seedRule(runtime, { mode: 'ai_filter' });
      seedAi(runtime);

      const result = await process(runtime, makeEvent());

      expect(result.status).toBe('ai_should_notify_false');
      expect(harness.dispatchCalls).toHaveLength(0);
      const audit = findEventAudit(runtime.db, result.auditId);
      expect(audit?.status).toBe('ai_should_notify_false');
      expect(audit?.routing.suppressed).toBe(true);
      expect(audit?.routing.suppressionReason).toBe('ai_should_notify_false');
      expect(audit?.ai.tokenUsage?.totalTokens).toBe(20);
      // Lifetime node counters live on the node row, so pruning audits never resets them.
      expect(listAiProviders(runtime.db)[0]?.stats).toMatchObject({
        analysisCount: 1,
        successCount: 1,
        failureCount: 0,
        promptTokens: 12,
        completionTokens: 8,
        totalTokens: 20,
      });
      setMessageRetentionDays(runtime.db, 7, NOW_MS);
      expect(runAuditRetentionPass(runtime.db, NOW_MS + 8 * DAY_MS).deleted).toBe(1);
      expect(findEventAudit(runtime.db, result.auditId)).toBeUndefined();
      expect(listAiProviders(runtime.db)[0]?.stats).toMatchObject({
        analysisCount: 1,
        totalTokens: 20,
      });
    } finally {
      runtime.close();
    }
  });

  it('bypasses AI for fast-path OTP rules and dispatches the original payload', async () => {
    const harness = createHarness();
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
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

  it('evaluates ignore terms strictly through AI contextual analysis', async () => {
    const harness = createHarness({
      aiContent: () =>
        JSON.stringify({
          shouldNotify: true,
          ignoredTopic: false,
          urgency: 'high',
          category: 'security',
          summary: 'Security alert mentioning a promo phishing attempt',
        }),
    });
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { mode: 'direct' });
      seedAi(runtime);
      setAiPolicy(runtime.db, { ignoreWords: '团购，\n  promo ,优惠券' }, NOW_MS);
      const directResult = await process(
        runtime,
        makeEvent({
          eventId: 'direct-literal-mention',
          sender: { name: 'PROMO Team' },
          title: '限时团购',
          content: '新优惠券',
        }),
      );
      expect(directResult.status).toBe('dispatched');
      expect(harness.aiCalls).toHaveLength(0);
      expect(harness.dispatchCalls).toHaveLength(1);

      // Even when the text literally contains an ignore term, AI evaluates full context.
      seedRule(runtime, { name: 'AI Rule', priority: 1, mode: 'ai_organize' });
      const contextualResult = await process(
        runtime,
        makeEvent({
          eventId: 'ai-contextual-allow',
          title: 'Beware of fake promo phishing',
          content: 'Your account received a suspicious 优惠券 phishing alert.',
        }),
      );
      expect(contextualResult.status).toBe('dispatched');
      expect(harness.aiCalls).toHaveLength(1);
      expect(JSON.stringify(harness.aiCalls[0])).toContain('promo');
      expect(JSON.stringify(harness.aiCalls[0])).toContain('优惠券');
      expect(harness.dispatchCalls).toHaveLength(2);
    } finally {
      runtime.close();
    }
  });

  it('blocks related topics even on organizing routes and respects an empty ignore list', async () => {
    const harness = createHarness({
      aiContent: () =>
        JSON.stringify({
          shouldNotify: false,
          ignoredTopic: true,
          summary: 'Discounts',
        }),
    });
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { mode: 'ai_organize' });
      seedAi(runtime);
      setAiPolicy(runtime.db, { ignoreWords: '促销' }, NOW_MS);
      const event = makeEvent({ content: 'Flash sale' });
      expect((await process(runtime, event)).status).toBe('ignored_topic');
      expect(JSON.stringify(harness.aiCalls[0])).toContain('促销');
      expect(JSON.stringify(harness.aiCalls[0])).toContain('ignoredTopic');
      expect(harness.dispatchCalls).toHaveLength(0);
      setAiPolicy(runtime.db, { ignoreWords: '' }, NOW_MS);
      expect((await process(runtime, { ...event, eventId: 'allowed' })).status).toBe('dispatched');
      expect(harness.dispatchCalls).toHaveLength(1);
    } finally {
      runtime.close();
    }
  });

  it('honours an ignored topic when a corrupted summary would trigger original delivery', async () => {
    const harness = createHarness({
      aiContent: () =>
        JSON.stringify({
          ignoredTopic: true,
          shouldNotify: false,
          summary: 'Sale {{OTP_ffffffffffff}}',
        }),
    });
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { mode: 'ai_organize' });
      seedAi(runtime);
      setAiPolicy(runtime.db, { ignoreWords: '促销' }, NOW_MS);
      const result = await process(runtime, makeEvent({ content: 'Flash sale' }));
      expect(result).toMatchObject({ aiStatus: 'corrupted_placeholder', status: 'ignored_topic' });
      expect(findEventAudit(runtime.db, result.auditId)?.routing.suppressionReason).toBe(
        'ignored_topic',
      );
      expect(harness.dispatchCalls).toHaveLength(0);
    } finally {
      runtime.close();
    }
  });

  it('retains a missing OTP for summary-only delivery while preserving the raw analysis', async () => {
    const harness = createHarness({
      aiContent: () => JSON.stringify({ category: '验证码', summary: '登录验证，5 分钟内有效' }),
    });
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { messageTemplate: '{{ai.summary}}' });
      seedAi(runtime);
      setAiPolicy(runtime.db, { extra: '优先提醒确认登录请求' }, NOW_MS);
      const result = await process(
        runtime,
        makeEvent({ content: 'Your verification code is 654321. Valid for 5 minutes.' }),
      );
      expect(harness.dispatchCalls[0]?.content).toContain('654321');
      expect(harness.dispatchCalls[0]?.content).toContain('5 分钟内有效');
      expect(JSON.stringify(harness.aiCalls)).not.toContain('654321');
      const audit = findEventAudit(runtime.db, result.auditId);
      expect(JSON.stringify(harness.aiCalls)).toContain('优先提醒确认登录请求');
      expect(JSON.stringify(audit)).not.toContain('优先提醒确认登录请求');
      expect(audit?.ai.output?.summary).toBe('登录验证，5 分钟内有效\n654321');
      expect(audit?.ai.providerOutput?.summary).toBe('登录验证，5 分钟内有效');
      expect(audit?.ai.output?.category).toBe('verification');
      expect(audit?.normalized.event.content).toContain('654321');
      expect(JSON.stringify(harness.aiCalls)).not.toContain('654321');
    } finally {
      runtime.close();
    }
  });

  it('uses the restored AI result for both dispatch and the internal audit', async () => {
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
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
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
      expect(audit?.normalized.event.content).toBe(event.content);
      expect(audit?.ai.output?.summary).toContain(SYNTHETIC_KEY);
      expect(JSON.stringify(harness.aiCalls)).not.toContain(SYNTHETIC_KEY);
      expect(audit?.ingress.headers.authorization).toBe('[redacted]');
      expect(audit?.ai.output?.summary).toContain('654321');
      expect(audit?.redaction.hits.some((hit) => hit.type === 'OTP')).toBe(true);
    } finally {
      runtime.close();
    }
  });

  it('forwards the original by default on AI failure, keeps placeholders out, and honors drop/pause', async () => {
    const dropHarness = createHarness({ aiStatus: 500 });
    const dropRuntime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: dropHarness.fetchImpl,
      gateway: dropHarness.gateway,
    });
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

    const pauseHarness = createHarness({ aiStatus: 500 });
    const pauseRuntime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: pauseHarness.fetchImpl,
      gateway: pauseHarness.gateway,
    });
    try {
      seedSourceWith(pauseRuntime);
      seedRule(pauseRuntime, { aiFailureFallback: 'pause' });
      seedAi(pauseRuntime);

      const paused = await process(pauseRuntime, makeEvent());
      expect(paused.status).toBe('dropped');
      expect(pauseHarness.dispatchCalls).toHaveLength(0);
      expect(findEventAudit(pauseRuntime.db, paused.auditId)?.routing.routes[0]?.reason).toBe(
        'ai_unavailable_paused',
      );
    } finally {
      pauseRuntime.close();
    }

    const forwardHarness = createHarness({ aiStatus: 500 });
    const forwardRuntime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: forwardHarness.fetchImpl,
      gateway: forwardHarness.gateway,
    });
    try {
      seedSourceWith(forwardRuntime);
      // No aiFailureFallback: fresh AI rules default to forwarding the original message.
      seedRule(forwardRuntime, { contentPreset: 'smart' });
      seedAi(forwardRuntime);

      const forwarded = await process(
        forwardRuntime,
        makeEvent({ content: `Your verification code is 654321 and key ${SYNTHETIC_KEY}` }),
      );
      expect(forwarded.status).toBe('dispatched');
      expect(forwardHarness.dispatchCalls).toHaveLength(1);
      const content = String(forwardHarness.dispatchCalls[0]?.content);
      expect(content).toContain('654321');
      expect(content).toContain(SYNTHETIC_KEY);
      expect(content).not.toContain('{{OTP_');
      expect(content).not.toContain('{{SECRET_');
      const audit = findEventAudit(forwardRuntime.db, forwarded.auditId);
      expect(audit?.ai.fallbackApplied).toBe(true);
    } finally {
      forwardRuntime.close();
    }
  });

  it('keeps post-rule AI filters distinct from unmatched events and lets a successful rule win', async () => {
    const harness = createHarness({
      aiContent: () =>
        JSON.stringify({
          shouldNotify: true,
          urgency: 'high',
          category: 'marketing',
          summary: 'Promo',
        }),
    });
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, {
        name: 'No marketing',
        mode: 'ai_filter',
        conditions: { aiExcludedCategories: ['marketing'] },
      });
      seedRule(runtime, {
        name: 'Direct copy',
        mode: 'direct',
        stopOnMatch: false,
        conditions: { title: { mode: 'equals', value: 'Login verification', caseSensitive: true } },
      });
      seedAi(runtime);

      // The direct rule also matches, so the delivered route wins over the filtered filter rule.
      const delivered = await process(runtime, makeEvent({ eventId: 'multi-success' }));
      expect(delivered.status).toBe('dispatched');
      expect(harness.dispatchCalls).toHaveLength(1);

      // With only the filter rule matching, the event entered a rule and was filtered, not unrouted.
      const filtered = await process(
        runtime,
        makeEvent({ eventId: 'filtered-only', title: 'Different subject' }),
      );
      expect(filtered.status).toBe('ai_category_filtered');
      const audit = findEventAudit(runtime.db, filtered.auditId);
      expect(audit?.status).toBe('ai_category_filtered');
      expect(audit?.routing.suppressionReason).toBe('ai_category_filtered');
      expect(audit?.routing.matchedRules).toHaveLength(0);
    } finally {
      runtime.close();
    }
  });

  it('reports an explicit shouldNotify condition mismatch without mislabeling the AI verdict', async () => {
    const harness = createHarness({
      aiContent: () =>
        JSON.stringify({
          shouldNotify: true,
          urgency: 'normal',
          category: 'notice',
          summary: 'Notice',
        }),
    });
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, {
        mode: 'ai_organize',
        conditions: { aiShouldNotify: false },
      });
      seedAi(runtime);
      const result = await process(runtime, makeEvent({ eventId: 'should-notify-mismatch' }));
      expect(result.status).toBe('ai_condition_filtered');
      const audit = findEventAudit(runtime.db, result.auditId);
      expect(audit?.routing.suppressionReason).toBe('ai_condition_filtered');
      expect(audit?.routing.suppressionReason).not.toBe('ai_should_notify_false');
      expect(harness.dispatchCalls).toHaveLength(0);
    } finally {
      runtime.close();
    }
  });

  it('routes mailbox conditions only for trusted internal events, not forged external metadata', async () => {
    const harness = createHarness();
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, {
        conditions: { mailboxIds: ['mailbox-work'] },
        aiPolicy: 'skip_fast_path',
      });
      const forged = makeEvent({ metadata: { accountId: 'mailbox-work' } });
      const external = await process(runtime, forged);
      expect(external.status).toBe('unrouted');
      expect(
        findEventAudit(runtime.db, external.auditId)?.routing.suppressionReason,
      ).toBeUndefined();
      expect(harness.dispatchCalls).toHaveLength(0);

      const internal = await runtime.processEvent(forged, {
        origin: 'internal',
        sourceKey: forged.sourceKey,
        receivedAt: forged.receivedAt,
      });
      expect(internal.status).toBe('dispatched');
      expect(harness.dispatchCalls).toHaveLength(1);
    } finally {
      runtime.close();
    }
  });

  it('retains replay payloads alongside message records until message retention expires', async () => {
    const harness = createHarness();
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { aiPolicy: 'skip_fast_path' });
      setMessageRetentionDays(runtime.db, 7, NOW_MS);

      const result = await process(runtime, makeEvent());
      const created = listEventAudits(runtime.db, { limit: 10, offset: 0 });
      expect(created.items[0]?.hasRawPayload).toBe(true);
      expect(readAuditRawPayload(runtime.db, result.auditId, TEST_ENCRYPT_KEY)).toBeDefined();

      const beforeExpiry = runAuditRetentionPass(runtime.db, NOW_MS + 6 * DAY_MS);
      expect(beforeExpiry.deleted).toBe(0);
      expect(findEventAudit(runtime.db, result.auditId)?.hasRawPayload).toBe(true);

      const afterRetention = runAuditRetentionPass(runtime.db, NOW_MS + 8 * DAY_MS);
      expect(afterRetention.deleted).toBe(1);
      expect(findEventAudit(runtime.db, result.auditId)).toBeUndefined();
    } finally {
      runtime.close();
    }
  });

  it('restores model-detected names and addresses for push while AI only sees placeholders', async () => {
    const harness = createHarness({
      aiContent: (text) =>
        JSON.stringify({
          shouldNotify: true,
          urgency: 'normal',
          category: 'notice',
          summary: text,
          reason: 'context',
          tags: [],
        }),
    });
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
      guard: new FakeGuardController({
        detector: new ContextualGuardDetector(),
        state: 'ready',
        installed: true,
      }),
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { messageTemplate: '{{ai.summary}}' });
      seedAi(runtime);

      const result = await process(
        runtime,
        makeEvent({
          content: `${PERSON} 住在${HOME_ADDRESS}，电话 13800138000`,
        }),
      );

      expect(result.status).toBe('dispatched');
      const aiPayload = JSON.stringify(harness.aiCalls[0]);
      expect(aiPayload).not.toContain(PERSON);
      expect(aiPayload).not.toContain(HOME_ADDRESS);
      expect(aiPayload).toContain('{{NAME_');
      expect(aiPayload).toContain('{{ADDRESS_');

      const pushed = String(harness.dispatchCalls[0]?.content);
      expect(pushed).toContain(PERSON);
      expect(pushed).toContain(HOME_ADDRESS);

      const audit = findEventAudit(runtime.db, result.auditId);
      expect(audit?.ai.output?.summary).toContain(PERSON);
      expect(audit?.redaction.hits.some((hit) => hit.type === 'NAME')).toBe(true);
    } finally {
      runtime.close();
    }
  });

  it('dispatches matching rules with the same alias only once', async () => {
    const harness = createHarness();
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, {
        name: 'First',
        aiPolicy: 'skip_fast_path',
        targetChannelAlias: 'alerts',
        targetChannelAliases: ['alerts'],
        stopOnMatch: false,
        messageTemplate: 'first rule',
      });
      seedRule(runtime, {
        name: 'Second',
        aiPolicy: 'skip_fast_path',
        targetChannelAlias: 'alerts',
        targetChannelAliases: ['alerts'],
        stopOnMatch: false,
        messageTemplate: 'second rule',
      });

      await process(runtime, makeEvent());

      expect(harness.dispatchCalls).toHaveLength(1);
    } finally {
      runtime.close();
    }
  });

  it('sends overlapping single target and group aliases atomically for one rule', async () => {
    const harness = createHarness();
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: harness.fetchImpl,
      gateway: harness.gateway,
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, {
        aiPolicy: 'skip_fast_path',
        targetChannelAlias: 'tg-personal',
        targetChannelAliases: ['tg-personal', 'alerts-group'],
        messageTemplate: 'overlap',
      });

      await process(runtime, makeEvent());

      expect(harness.dispatchCalls).toHaveLength(1);
      expect(harness.dispatchCalls[0]?.channelAlias).toBe('tg-personal');
      expect(harness.dispatchCalls[0]?.channelAliases).toEqual(['tg-personal', 'alerts-group']);
    } finally {
      runtime.close();
    }
  });
});
