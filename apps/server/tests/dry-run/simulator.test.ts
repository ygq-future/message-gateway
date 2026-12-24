import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import { setAiPolicy } from '../../src/ai/providers';
import type { FetchLike } from '../../src/ai/types';
import { listEventAudits } from '../../src/audit/store';
import { runDryRun } from '../../src/dry-run/simulator';
import { RedactionInputTooLargeError } from '../../src/redaction/regex-detector';
import { createRoutingRule } from '../../src/routing/store';
import { routingRuleInputSchema } from '../../src/routing/types';
import {
  adminCookieHeader,
  createTestAdminApp,
  createTestRuntime,
  seedQualifiedAiProvider,
  seedSource,
} from '../testing';

const NOW_MS = 1_700_000_000_000;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeEvent(overrides: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-dry-1',
    idempotencyKey: 'idem-dry-1',
    sourceType: 'sms',
    sourceKey: 'android-sms',
    occurredAt: '2026-12-11T01:00:00.000Z',
    receivedAt: '2026-12-11T01:00:01.000Z',
    sender: { address: '+10086' },
    title: '',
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
  overrides: Record<string, unknown> = {},
) {
  return createRoutingRule(
    runtime.db,
    routingRuleInputSchema.parse({
      name: 'Alert route',
      targetChannelAlias: 'alerts',
      ...(overrides.aiPolicy === 'skip_fast_path' ? {} : { mode: 'ai_organize' }),
      messageTemplate: '{{event.content}}',
      ...overrides,
    }),
    NOW_MS,
  );
}

interface DryRunResponse {
  ok: boolean;
  sourceKey: string;
  importedFromAuditId: string | null;
  warnings: string[];
  stages: {
    ingress: { sourceKey: string; bodyBytes: number };
    normalized: { event: { content: string; metadata: Record<string, unknown> }; hits: unknown[] };
    redaction: {
      aiSafePayload: { content: string } | null;
      totalHits: number;
      reports: Array<{ field: string; spans: Array<{ start: number; placeholder: string }> }>;
    };
    ai: {
      status: string;
      rawOutput: { summary: string } | null;
      output: { summary: string } | null;
      tokenUsage: { totalTokens?: number } | null;
      externalRequestMade?: boolean;
      error?: string | null;
    };
    routing: {
      suppressed: boolean;
      suppressionReason: string | null;
      previews: Array<{
        wouldDispatch: boolean;
        content?: string;
        channelAlias: string;
        mode: string;
        contentPreset: string;
        fallbackApplied?: boolean;
        reason?: string;
      }>;
    };
  };
  restoration: {
    summary: { text: string; spans: Array<{ start: number; end: number }> } | null;
  };
}

function adminHeaders(): Record<string, string> {
  return {
    'content-type': 'application/json',
    cookie: adminCookieHeader(NOW_MS),
  };
}

async function requestDryRun(
  app: ReturnType<typeof createTestAdminApp>,
  body: unknown,
): Promise<DryRunResponse> {
  const response = await app.request('/api/dry-run', {
    method: 'POST',
    headers: adminHeaders(),
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as DryRunResponse;
}

describe('Dry-Run simulator', () => {
  it('extends the listener idle window only for validated live analysis', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () =>
        Promise.resolve(
          jsonResponse({ choices: [{ message: { content: '{"shouldNotify":true}' } }] }),
        ),
    });
    try {
      seedSourceWith(runtime);
      seedQualifiedAiProvider(runtime, {}, { enableMaster: true, nowMs: NOW_MS });
      const app = createTestAdminApp(runtime);
      const deadlines: number[] = [];
      const env = { timeout: (_request: Request, seconds: number) => deadlines.push(seconds) };
      for (const aiMode of ['invalid', 'mock', 'live']) {
        const response = await app.request(
          '/api/dry-run',
          {
            method: 'POST',
            headers: adminHeaders(),
            body: JSON.stringify({ sourceKey: 'android-sms', body: { text: 'Notice' }, aiMode }),
          },
          env,
        );
        expect(response.status).toBe(aiMode === 'invalid' ? 400 : 200);
        expect(deadlines).toEqual(aiMode === 'live' ? [0] : []);
      }
    } finally {
      runtime.close();
    }
  });

  it('returns all five stages with char-level redaction spans and zero side effects', async () => {
    let fetchCalls = 0;
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => {
        fetchCalls += 1;
        return Promise.resolve(new Response('not found', { status: 404 }));
      },
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime);
      const before = listEventAudits(runtime.db, { limit: 10, offset: 0 }).total;
      const app = createTestAdminApp(runtime);

      const result = await requestDryRun(app, {
        sourceKey: 'android-sms',
        body: { text: 'Your verification code is 654321' },
        aiMode: 'mock',
      });

      expect(result.stages.ingress.sourceKey).toBe('android-sms');
      expect(result.stages.normalized.event.content).toContain('654321');
      expect(result.stages.redaction.aiSafePayload?.content).not.toContain('654321');
      expect(result.stages.redaction.totalHits).toBeGreaterThan(0);
      expect(result.stages.redaction.reports[0]?.spans[0]?.placeholder).toContain('{{OTP_');
      expect(result.stages.ai.status).toBe('ok');
      expect(result.stages.routing.suppressed).toBe(false);
      expect(result.stages.routing.previews).toHaveLength(1);
      expect(result.stages.routing.previews[0]?.wouldDispatch).toBe(true);
      expect(result.stages.routing.previews[0]?.content).toContain('654321');
      expect(fetchCalls).toBe(0);

      const after = listEventAudits(runtime.db, { limit: 10, offset: 0 }).total;
      expect(after).toBe(before);
    } finally {
      runtime.close();
    }
  });

  it('previews the source confirmation link when the AI summary omits it', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { mode: 'ai_organize', contentPreset: 'smart' });
      const link = 'http://manager.example.org/account/confirm-email/abc:123:def/';
      const result = await requestDryRun(createTestAdminApp(runtime), {
        sourceKey: 'android-sms',
        body: { text: `Confirm email address:\n${link}\nSupport: https://example.org/help` },
        aiMode: 'mock',
        mockPatch: { summary: 'Confirm your email' },
      });
      expect(result.stages.ai.rawOutput?.summary).toBe('Confirm your email');
      expect(result.stages.ai.output?.summary).toBe(`Confirm your email\n${link}`);
      expect(result.stages.routing.previews[0]?.content).toContain(link);
      expect(result.stages.routing.previews[0]?.content).not.toContain('/help');
    } finally {
      runtime.close();
    }
  });

  it('previews no delivery for an ignored topic with a corrupted summary', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { mode: 'ai_organize' });
      setAiPolicy(runtime.db, { ignoreWords: '促销' }, NOW_MS);
      const result = await requestDryRun(createTestAdminApp(runtime), {
        sourceKey: 'android-sms',
        body: { text: 'Flash sale' },
        aiMode: 'mock',
        mockPatch: { ignoredTopic: true, summary: 'Sale {{OTP_ffffffffffff}}' },
      });
      expect(result.stages.ai.status).toBe('corrupted_placeholder');
      expect(result.stages.routing.suppressionReason).toBe('ignored_topic');
      expect(result.stages.routing.previews).toEqual([]);
    } finally {
      runtime.close();
    }
  });

  it('runs live AI and reports the placeholder-safe payload plus restoration spans', async () => {
    const aiCalls: string[] = [];
    const fetchImpl: FetchLike = (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (!url.endsWith('/chat/completions')) {
        return Promise.resolve(new Response('gateway must not be called', { status: 500 }));
      }
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        messages: Array<{ content: string }>;
      };
      aiCalls.push(body.messages[0]?.content ?? '');
      const parsedPayload = JSON.parse(body.messages[1]?.content ?? '{}') as {
        text?: string;
      };
      const text = parsedPayload.text ?? '';
      const placeholder = /{{OTP_[a-f0-9]+}}/.exec(text)?.[0] ?? 'code';
      return Promise.resolve(
        jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  shouldNotify: true,
                  urgency: 'high',
                  category: 'otp',
                  summary: `Verification ${placeholder}`,
                  reason: 'time-sensitive',
                  tags: [],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        }),
      );
    };

    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { messageTemplate: '{{ai.summary}}' });
      seedQualifiedAiProvider(runtime, { timeoutMs: 2000 }, { enableMaster: true, nowMs: NOW_MS });
      setAiPolicy(runtime.db, { summary: '保留金额、交易币种及付款期限' }, NOW_MS);
      const before = listEventAudits(runtime.db, { limit: 10, offset: 0 }).total;
      const app = createTestAdminApp(runtime);

      const result = await requestDryRun(app, {
        sourceKey: 'android-sms',
        rawBody: JSON.stringify({ text: 'Your verification code is 654321' }),
        aiMode: 'live',
      });

      expect(aiCalls).toHaveLength(1);
      expect(aiCalls[0]).toContain('保留金额、交易币种及付款期限');
      expect(aiCalls[0]).not.toContain('654321');
      expect(result.stages.ai.status).toBe('ok');
      expect(result.stages.ai.rawOutput?.summary).toContain('{{OTP_');
      expect(result.stages.ai.output?.summary).toContain('654321');
      expect(result.stages.ai.tokenUsage?.totalTokens).toBe(8);
      expect(result.restoration.summary?.text).toContain('654321');
      expect(result.restoration.summary?.spans.length).toBeGreaterThan(0);
      expect(result.stages.routing.previews[0]?.content).toContain('654321');
      const after = listEventAudits(runtime.db, { limit: 10, offset: 0 }).total;
      expect(after).toBe(before);
    } finally {
      runtime.close();
    }
  });

  it('evaluates ignore terms via live AI contextual judgment during dry-run', async () => {
    let aiIgnored = false;
    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  shouldNotify: !aiIgnored,
                  ignoredTopic: aiIgnored,
                  urgency: 'normal',
                  category: 'general',
                  summary: 'Contextual analysis',
                  reason: aiIgnored ? 'promo topic' : 'genuine account notice',
                  tags: [],
                }),
              },
            },
          ],
        }),
      );
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { mode: 'ai_organize' });
      seedQualifiedAiProvider(runtime, {}, { enableMaster: true, nowMs: NOW_MS });
      setAiPolicy(runtime.db, { ignoreWords: '团购' }, NOW_MS);

      const allowed = await requestDryRun(createTestAdminApp(runtime), {
        sourceKey: 'android-sms',
        rawBody: JSON.stringify({ text: '警惕假冒团购退款诈骗' }),
        aiMode: 'live',
      });
      expect(allowed.stages.ai.externalRequestMade).toBe(true);
      expect(allowed.stages.routing.suppressionReason).toBeNull();
      expect(allowed.stages.routing.previews).toHaveLength(1);

      aiIgnored = true;
      const blocked = await requestDryRun(createTestAdminApp(runtime), {
        sourceKey: 'android-sms',
        rawBody: JSON.stringify({ text: '限时特惠抢购' }),
        aiMode: 'live',
      });
      expect(blocked.stages.ai.externalRequestMade).toBe(true);
      expect(blocked.stages.routing.suppressionReason).toBe('ignored_topic');
      expect(blocked.stages.routing.previews).toEqual([]);
    } finally {
      runtime.close();
    }
  });

  it('rejects live dry-run when the global switch is off or no provider is qualified', async () => {
    let aiCalls = 0;
    const fetchImpl: FetchLike = () => {
      aiCalls += 1;
      return Promise.resolve(new Response('must not be called', { status: 500 }));
    };
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      seedSourceWith(runtime);
      seedRule(runtime);
      seedQualifiedAiProvider(runtime, { timeoutMs: 2000 }, { enableMaster: false, nowMs: NOW_MS });
      const app = createTestAdminApp(runtime);

      const response = await app.request('/api/dry-run', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          sourceKey: 'android-sms',
          rawBody: JSON.stringify({ text: 'Your verification code is 654321' }),
          aiMode: 'live',
        }),
      });
      expect(response.status).toBe(409);
      const body = (await response.json()) as { code?: string };
      expect(body.code).toBe('ai_not_ready');
      expect(aiCalls).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('imports a retained audit payload for local replay', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => Promise.resolve(new Response('not found', { status: 404 })),
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { aiPolicy: 'skip_fast_path' });
      const event = makeEvent();
      const processed = await runtime.processEvent(event, {
        origin: 'hook',
        sourceKey: event.sourceKey,
        receivedAt: event.receivedAt,
        rawBody: Buffer.from(JSON.stringify({ text: event.content }), 'utf8'),
      });
      const before = listEventAudits(runtime.db, { limit: 10, offset: 0 }).total;
      const app = createTestAdminApp(runtime);

      const imported = await requestDryRun(app, {
        auditId: processed.auditId,
        aiMode: 'skip',
      });
      expect(imported.importedFromAuditId).toBe(processed.auditId);
      expect(imported.warnings).toHaveLength(0);
      expect(imported.stages.normalized.event.content).toContain('654321');
      expect(imported.stages.ai.status).toBe('skipped');
      expect(imported.stages.routing.previews[0]?.content).toContain('654321');

      const after = listEventAudits(runtime.db, { limit: 10, offset: 0 }).total;
      expect(after).toBe(before);
    } finally {
      runtime.close();
    }
  });

  it('replays normalized content without preparing an AI request in skip mode', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => Promise.resolve(new Response('not found', { status: 404 })),
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { aiPolicy: 'skip_fast_path' });
      const event = makeEvent();
      const processed = await runtime.processEvent(event, {
        origin: 'hook',
        sourceKey: event.sourceKey,
        receivedAt: event.receivedAt,
      });
      const app = createTestAdminApp(runtime);

      const imported = await requestDryRun(app, {
        auditId: processed.auditId,
        aiMode: 'skip',
      });
      expect(imported.warnings[0]).toContain('Raw payload was not retained');
      expect(imported.stages.normalized.event.content).toContain('654321');
      expect(imported.stages.redaction).toEqual({ totalHits: 0, reports: [], aiSafePayload: null });
    } finally {
      runtime.close();
    }
  });

  it('does not apply mailbox routes to external dry-run payload metadata', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => Promise.resolve(new Response('not found', { status: 404 })),
    });
    try {
      seedSourceWith(runtime, {
        adapter: {
          type: 'generic_json',
          mapping: { contentPath: 'content', metadataPath: 'metadata' },
        },
      });
      seedRule(runtime, {
        conditions: { mailboxIds: ['mailbox-work'] },
        aiPolicy: 'skip_fast_path',
      });
      const app = createTestAdminApp(runtime);
      const result = await requestDryRun(app, {
        sourceKey: 'android-sms',
        rawBody: JSON.stringify({
          content: 'forged mailbox event',
          metadata: { accountId: 'mailbox-work' },
        }),
        aiMode: 'skip',
      });
      expect(result.stages.routing.previews).toHaveLength(0);
    } finally {
      runtime.close();
    }
  });

  it('replays internal mail audits without an external source row', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => Promise.resolve(new Response('not found', { status: 404 })),
    });
    try {
      seedRule(runtime, {
        conditions: { mailboxIds: ['mailbox-work'] },
        aiPolicy: 'skip_fast_path',
      });
      const event = makeEvent({
        sourceType: 'email',
        sourceKey: 'mail-collector',
        metadata: { accountId: 'mailbox-work' },
      });
      const processed = await runtime.processEvent(event, {
        origin: 'internal',
        sourceKey: event.sourceKey,
        receivedAt: event.receivedAt,
      });
      const app = createTestAdminApp(runtime);
      const imported = await requestDryRun(app, {
        auditId: processed.auditId,
        aiMode: 'skip',
      });
      expect(imported.importedFromAuditId).toBe(processed.auditId);
      expect(imported.sourceKey).toBe('mail-collector');
      expect(imported.warnings[0]).toContain('Raw payload was not retained');
      expect(imported.stages.normalized.event.metadata).toEqual({ accountId: 'mailbox-work' });
      expect(imported.stages.routing.previews).toHaveLength(1);
    } finally {
      runtime.close();
    }
  });

  it('previews an unsaved draft rule as the only rule, using the smart preset', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => Promise.resolve(new Response('not found', { status: 404 })),
    });
    try {
      seedSourceWith(runtime);
      // A persisted rule that would also match must not leak into a draft preview.
      seedRule(runtime, { name: 'Persisted', targetChannelAlias: 'digest' });
      const app = createTestAdminApp(runtime);

      const result = await requestDryRun(app, {
        sourceKey: 'android-sms',
        body: { text: 'Your verification code is 654321' },
        aiMode: 'mock',
        draftRule: {
          name: 'Draft',
          targetChannelAlias: 'draft-channel',
          mode: 'ai_organize',
        },
      });

      expect(result.stages.routing.suppressed).toBe(false);
      expect(result.stages.routing.previews).toHaveLength(1);
      const preview = result.stages.routing.previews[0];
      expect(preview?.channelAlias).toBe('draft-channel');
      expect(preview?.mode).toBe('ai_organize');
      expect(preview?.contentPreset).toBe('smart');
      expect(preview?.wouldDispatch).toBe(true);
      expect(preview?.content).toContain('654321');
      expect(preview?.content).toContain('📥 来源 · Android SMS');
    } finally {
      runtime.close();
    }
  });

  it('forwards original on AI failure by default, respects explicit pause, and keeps placeholders out', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => Promise.resolve(new Response('not found', { status: 404 })),
    });
    try {
      seedSourceWith(runtime);
      const app = createTestAdminApp(runtime);

      const paused = await requestDryRun(app, {
        sourceKey: 'android-sms',
        body: { text: 'Your verification code is 654321' },
        aiMode: 'skip',
        draftRule: {
          name: 'Draft',
          targetChannelAlias: 'draft-channel',
          contentPreset: 'smart',
          mode: 'direct',
          aiFailureFallback: 'pause',
        },
      });
      expect(paused.stages.routing.previews[0]?.wouldDispatch).toBe(false);
      expect(paused.stages.routing.previews[0]?.reason).toBe('ai_unavailable_paused');

      const result = await requestDryRun(app, {
        sourceKey: 'android-sms',
        body: { text: 'Your verification code is 654321' },
        aiMode: 'skip',
        draftRule: {
          name: 'Draft',
          targetChannelAlias: 'draft-channel',
          contentPreset: 'smart',
          mode: 'direct',
        },
      });

      const preview = result.stages.routing.previews[0];
      expect(preview?.wouldDispatch).toBe(true);
      expect(preview?.fallbackApplied).toBe(true);
      expect(preview?.content).toContain('Your verification code is 654321');
      expect(preview?.content).not.toContain('{{OTP_');
      expect(preview?.content).toContain('Android SMS');
    } finally {
      runtime.close();
    }
  });

  it('surfaces refined post-rule filter reasons in the Dry-Run routing stage', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => Promise.resolve(new Response('not found', { status: 404 })),
    });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, {
        name: 'Finance only',
        mode: 'ai_organize',
        conditions: { aiCategories: ['finance'] },
      });
      const app = createTestAdminApp(runtime);

      const categoryFiltered = await requestDryRun(app, {
        sourceKey: 'android-sms',
        body: { text: 'Marketing blast' },
        aiMode: 'mock',
        mockPatch: { shouldNotify: true, urgency: 'normal', category: 'marketing' },
      });
      expect(categoryFiltered.stages.routing.suppressed).toBe(true);
      expect(categoryFiltered.stages.routing.suppressionReason).toBe('ai_category_filtered');
      expect(categoryFiltered.stages.routing.previews).toHaveLength(0);

      const requiresFalse = await requestDryRun(app, {
        sourceKey: 'android-sms',
        body: { text: 'Marketing blast' },
        aiMode: 'mock',
        mockPatch: { shouldNotify: true, urgency: 'normal', category: 'finance' },
        draftRule: {
          name: 'Only when AI declines',
          targetChannelAlias: 'draft-channel',
          mode: 'ai_organize',
          conditions: { aiShouldNotify: false },
        },
      });
      expect(requiresFalse.stages.routing.suppressed).toBe(true);
      expect(requiresFalse.stages.routing.suppressionReason).toBe('ai_condition_filtered');
      expect(requiresFalse.stages.routing.previews).toHaveLength(0);

      const unmatched = await requestDryRun(app, {
        sourceKey: 'android-sms',
        body: { text: 'Marketing blast' },
        aiMode: 'mock',
        mockPatch: { shouldNotify: true, urgency: 'normal', category: 'marketing' },
        draftRule: {
          name: 'Other source',
          targetChannelAlias: 'draft-channel',
          mode: 'direct',
          conditions: { sourceKeys: ['other-source'] },
        },
      });
      expect(unmatched.stages.routing.suppressed).toBe(false);
      expect(unmatched.stages.routing.suppressionReason).toBeNull();
      expect(unmatched.stages.routing.previews).toHaveLength(0);
    } finally {
      runtime.close();
    }
  });

  it('only suppresses a draft preview in ai_filter mode', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => Promise.resolve(new Response('not found', { status: 404 })),
    });
    try {
      seedSourceWith(runtime);
      const app = createTestAdminApp(runtime);
      const draft = {
        name: 'Draft',
        targetChannelAlias: 'draft-channel',
        mode: 'ai_filter' as const,
      };

      const filtered = await requestDryRun(app, {
        sourceKey: 'android-sms',
        body: { text: 'Your verification code is 654321' },
        aiMode: 'mock',
        mockPatch: { shouldNotify: false },
        draftRule: draft,
      });
      expect(filtered.stages.routing.suppressed).toBe(true);
      expect(filtered.stages.routing.previews).toHaveLength(0);

      const excluded = await requestDryRun(app, {
        sourceKey: 'android-sms',
        body: { text: 'Social activity' },
        aiMode: 'mock',
        mockPatch: { shouldNotify: true, urgency: 'normal', category: 'SOCIAL' },
        draftRule: { ...draft, conditions: { aiExcludedCategories: ['social'] } },
      });
      expect(excluded.stages.routing.suppressionReason).toBe('ai_category_filtered');
      expect(excluded.stages.routing.previews).toHaveLength(0);

      const unrelated = await requestDryRun(app, {
        sourceKey: 'android-sms',
        body: { text: 'Unrelated message' },
        aiMode: 'mock',
        mockPatch: { shouldNotify: false },
        draftRule: { ...draft, conditions: { sourceKeys: ['other-source'] } },
      });
      expect(unrelated.stages.ai.status).toBe('skipped');
      expect(unrelated.stages.redaction.totalHits).toBe(0);
      expect(unrelated.stages.redaction.aiSafePayload).toBeNull();
      expect(unrelated.stages.routing.suppressed).toBe(false);
      expect(unrelated.stages.routing.previews).toHaveLength(0);

      const organized = await requestDryRun(app, {
        sourceKey: 'android-sms',
        body: { text: 'Your verification code is 654321' },
        aiMode: 'mock',
        mockPatch: { shouldNotify: false },
        draftRule: { ...draft, mode: 'ai_organize' },
      });
      expect(organized.stages.routing.suppressed).toBe(false);
      expect(organized.stages.routing.previews).toHaveLength(1);
    } finally {
      runtime.close();
    }
  });

  it('previews a single delivery for identical target sets', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => Promise.resolve(new Response('not found', { status: 404 })),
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
      const app = createTestAdminApp(runtime);

      const result = await requestDryRun(app, {
        sourceKey: 'android-sms',
        body: { text: 'Your verification code is 654321' },
        aiMode: 'mock',
      });

      expect(result.stages.routing.previews).toMatchObject([{ wouldDispatch: true }]);
    } finally {
      runtime.close();
    }
  });

  it('fails over across qualified providers in live dry-run without writing usage or failure rows', async () => {
    const calledUrls: string[] = [];
    const fetchImpl: FetchLike = (input) => {
      const url = input instanceof Request ? input.url : input.toString();
      calledUrls.push(url);
      if (url.startsWith('https://primary.example.test')) {
        return Promise.resolve(new Response('upstream error', { status: 503 }));
      }
      return Promise.resolve(
        jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  shouldNotify: true,
                  urgency: 'high',
                  category: 'system',
                  summary: 'Recovered by secondary provider',
                  reason: 'failover succeeded',
                  tags: [],
                }),
              },
            },
          ],
        }),
      );
    };

    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { mode: 'ai_organize', messageTemplate: '{{ai.summary}}' });
      const primary = seedQualifiedAiProvider(
        runtime,
        { name: 'Primary', baseUrl: 'https://primary.example.test/v1', priority: 10 },
        { enableMaster: true, nowMs: NOW_MS },
      );
      const secondary = seedQualifiedAiProvider(
        runtime,
        { name: 'Secondary', baseUrl: 'https://secondary.example.test/v1', priority: 20 },
        { enableMaster: true, nowMs: NOW_MS },
      );

      const result = await requestDryRun(createTestAdminApp(runtime), {
        sourceKey: 'android-sms',
        body: { text: 'Disk space alert on server' },
        aiMode: 'live',
      });

      expect(calledUrls).toHaveLength(2);
      expect(result.stages.ai.status).toBe('ok');
      expect(result.stages.ai.output?.summary).toBe('Recovered by secondary provider');
      expect(result.stages.routing.previews[0]?.content).toContain(
        'Recovered by secondary provider',
      );

      // Dry-Run must record zero AI failures and zero node usage counters.
      const failureCount = runtime.db.client
        .query('SELECT COUNT(*) AS count FROM ai_failures')
        .get() as { count: number };
      expect(failureCount.count).toBe(0);
      const usageRows = runtime.db.client
        .query('SELECT id, analysis_count FROM ai_providers WHERE id IN (?, ?)')
        .all(primary.id, secondary.id) as Array<{ id: string; analysis_count: number }>;
      expect(usageRows.every((row) => row.analysis_count === 0)).toBe(true);
    } finally {
      runtime.close();
    }
  });

  it('applies AI_REDACTION_WINDOW and degrades cleanly to redaction_error on RedactionInputTooLargeError', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedSourceWith(runtime);
      seedRule(runtime, { mode: 'ai_organize' });

      const windowed = await requestDryRun(createTestAdminApp(runtime), {
        sourceKey: 'android-sms',
        body: { text: 'x'.repeat(20_000) },
        aiMode: 'mock',
      });
      expect(windowed.stages.ai.status).toBe('ok');
      expect(windowed.stages.redaction.aiSafePayload?.content.length ?? 0).toBeLessThan(20_000);

      const degraded = await runDryRun(
        {
          db: runtime.db,
          secrets: runtime.secrets,
          now: runtime.now,
          fetchImpl: runtime.fetchImpl,
          detector: {
            id: 'test-oversized',
            detect: () => {
              throw new RedactionInputTooLargeError(300_000, 200_000);
            },
          },
        },
        {
          sourceKey: 'android-sms',
          body: { text: 'oversized sample' },
          headers: {},
          aiMode: 'mock',
        },
      );
      expect(degraded.stages.ai.status).toBe('redaction_error');
      expect(degraded.stages.ai.error).toContain('200000');
    } finally {
      runtime.close();
    }
  });
});
