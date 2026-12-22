import { describe, expect, it } from 'bun:test';
import {
  canonicalEventSchema,
  type CanonicalEvent,
  type PushDispatchRequest,
  type PushDispatchResponse,
} from '@mg/shared';
import type { SystemOneKind, SystemOneSettingsView } from '@mg/shared/contracts';
import {
  buildSystemOneUrl,
  classifyEventWithSystemOne,
  evaluateSystemOneGate,
} from '../../src/ai/systemone';
import { AI_INPUT_HEAD_CHARS, AI_INPUT_TAIL_CHARS, truncateForAi } from '../../src/ai/triage';
import { buildAiSafeEvent } from '../../src/redaction/ai-safe-event';
import { PlaceholderVault } from '../../src/redaction/placeholder-vault';
import { findEventAudit, listEventAudits } from '../../src/audit/store';
import { RegexDetector } from '../../src/redaction/regex-detector';
import { listEnabledRedactionRules } from '../../src/redaction/rules';
import { runAiPipeline } from '../../src/ai/pipeline';
import { processEvent as runEventProcessor } from '../../src/processing/pipeline';
import { createRoutingRule } from '../../src/routing/store';
import { routingRuleInputSchema } from '../../src/routing/types';
import type { ChatGatewayPort, WebhookHubRuntime } from '../../src/runtime';
import {
  beginSystemOneProbe,
  getSystemOneConfig,
  recordSystemOneProbeResult,
  setSystemOneConfig,
  SYSTEM_ONE_SETTING_KEY,
  readSetting,
} from '../../src/settings';
import {
  adminCookieHeader,
  createFakeChatGatewayPort,
  createTestAdminApp,
  createTestRuntime,
  seedQualifiedAiProvider,
} from '../testing';

const NOW_MS = 1_700_000_000_000;

function makeEvent(overrides: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-systemone-1',
    idempotencyKey: 'idem-systemone-1',
    sourceType: 'email',
    sourceKey: 'inbox',
    occurredAt: '2026-12-21T08:00:00.000Z',
    receivedAt: '2026-12-21T08:00:01.000Z',
    sender: { name: 'Linear', address: 'auth@linear.example' },
    title: 'Login verification',
    content: 'Your verification code is 654321. Expires in 5 minutes.',
    tags: [],
    metadata: { accountId: 'mailbox-work', accountName: '工作邮箱' },
    ...overrides,
  });
}

function urlText(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function systemOneJsonResponse(overrides: {
  model?: string;
  verify?: number;
  security?: number;
  kind?: SystemOneKind;
  confidence?: number;
  status?: number;
}) {
  return new Response(
    JSON.stringify({
      model: overrides.model ?? 'jev-1.14.0',
      answers: {
        is_instant_verify: { type: 'noul', noul: overrides.verify ?? 0.98 },
        is_urgent_security: { type: 'noul', noul: overrides.security ?? 0.1 },
        kind: {
          type: 'choice',
          choice: overrides.kind ?? 'otp_code',
          confidence: overrides.confidence ?? 1,
        },
      },
      usage: { input_tokens: 420, output_tokens: 40 },
    }),
    { status: overrides.status ?? 200, headers: { 'content-type': 'application/json' } },
  );
}

function createFakeGateway(dispatched: PushDispatchRequest[]): ChatGatewayPort {
  return createFakeChatGatewayPort({
    dispatch: (request): Promise<PushDispatchResponse> => {
      dispatched.push(request);
      return Promise.resolve({
        ok: true,
        dispatchId: request.dispatchId,
        channelAlias: request.channelAlias,
        acceptedCount: 1,
        deduplicatedCount: 0,
        deliveries: [],
      });
    },
  });
}

function seedReadyChatAi(runtime: WebhookHubRuntime): void {
  seedQualifiedAiProvider(
    runtime,
    {
      name: 'Chat AI',
      baseUrl: 'https://chat.example.test/v1',
      apiKey: 'chat-test-key',
      model: 'test-model',
      timeoutMs: 2000,
    },
    { enableMaster: true, nowMs: NOW_MS },
  );
}

function qualifySystemOne(runtime: WebhookHubRuntime): void {
  const token = beginSystemOneProbe(runtime.db, NOW_MS);
  recordSystemOneProbeResult(runtime.db, {
    probeSeq: token.probeSeq,
    configVersion: token.configVersion,
    ok: true,
    model: 'jev-1.14.0',
    latencyMs: 300,
    testedAtMs: NOW_MS,
  });
}

describe('System One protocol client & dual gate', () => {
  it('builds /systemone URL without duplicating an existing suffix', () => {
    expect(buildSystemOneUrl('https://api.typesafe.ai/v1')).toBe(
      'https://api.typesafe.ai/v1/systemone',
    );
    expect(buildSystemOneUrl('https://api.typesafe.ai/v1/')).toBe(
      'https://api.typesafe.ai/v1/systemone',
    );
    expect(buildSystemOneUrl('http://localhost:8080/v1/systemone')).toBe(
      'http://localhost:8080/v1/systemone',
    );
  });

  it('requires both calibrated noul score and allowed kind', () => {
    const thresholds = {
      instantVerifyThreshold: 0.85,
      securityAlertThreshold: 0.8,
      routeSecurityAlerts: false,
    };

    expect(
      evaluateSystemOneGate(
        {
          model: 'jev-1.14.0',
          instantVerifyProbability: 0.98,
          urgentSecurityProbability: 0.1,
          kind: 'otp_code',
          kindConfidence: 1,
        },
        thresholds,
      ),
    ).toEqual({ matched: true, reason: 'systemone_instant_verify' });

    // Marketing preference mail can look like verify_link in choice while noul stays low.
    expect(
      evaluateSystemOneGate(
        {
          model: 'jev-1.14.0',
          instantVerifyProbability: 0.21,
          urgentSecurityProbability: 0.03,
          kind: 'verify_link',
          kindConfidence: 0.76,
        },
        thresholds,
      ),
    ).toEqual({ matched: false });

    // Security alerts bypass only when explicitly opted in.
    const secDecision = {
      model: 'jev-1.14.0',
      instantVerifyProbability: 0.2,
      urgentSecurityProbability: 0.89,
      kind: 'security_alert' as const,
      kindConfidence: 1,
    };
    expect(evaluateSystemOneGate(secDecision, thresholds)).toEqual({ matched: false });
    expect(
      evaluateSystemOneGate(secDecision, { ...thresholds, routeSecurityAlerts: true }),
    ).toEqual({ matched: true, reason: 'systemone_security_alert' });
  });

  it('redacts sensitive OTP values before calling /v1/systemone and passes custom proxy', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const seen: Array<{ url: string; body: string; auth: string | null; proxy?: string }> = [];
      setSystemOneConfig(
        runtime.db,
        {
          baseUrl: 'https://api.typesafe.ai/v1',
          model: 'jev-latest',
          apiKey: 'ts_test_key_123',
          proxyMode: 'custom',
          proxyUrl: 'http://127.0.0.1:7891',
        },
        runtime.secrets.encryptKey,
        NOW_MS,
      );
      qualifySystemOne(runtime);
      const config = setSystemOneConfig(
        runtime.db,
        { enabled: true },
        runtime.secrets.encryptKey,
        NOW_MS,
      );
      const detector = new RegexDetector(listEnabledRedactionRules(runtime.db));
      const result = await classifyEventWithSystemOne(makeEvent(), config, {
        detector,
        now: () => NOW_MS,
        fetchImpl: (input, init) => {
          const proxy =
            init && 'proxy' in init && typeof init.proxy === 'string' ? init.proxy : undefined;
          seen.push({
            url: urlText(input),
            body: typeof init?.body === 'string' ? init.body : '',
            auth: new Headers(init?.headers).get('authorization'),
            proxy,
          });
          return Promise.resolve(systemOneJsonResponse({ verify: 0.98, kind: 'otp_code' }));
        },
      });

      expect(result.matched).toBe(true);
      expect(result.reason).toBe('systemone_instant_verify');
      expect(result.externalRequestMade).toBe(true);
      expect(result.redactionMs).toBeGreaterThanOrEqual(0);
      expect(result.apiLatencyMs).toBeGreaterThanOrEqual(0);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.url).toBe('https://api.typesafe.ai/v1/systemone');
      expect(seen[0]?.auth).toBe('Bearer ts_test_key_123');
      expect(seen[0]?.proxy).toBe('http://127.0.0.1:7891');
      expect(seen[0]?.body).not.toContain('654321');
      expect(seen[0]?.body).toContain('{{OTP_');
      expect(seen[0]?.body).not.toContain('sourceKey');
    } finally {
      runtime.close();
    }
  });

  it('scans overlapped head/tail windows so boundary secrets stay intact in one unified report', async () => {
    const headSecret = '13812345678';
    const tailSecret = '13987654321';
    const headPad = 'a'.repeat(AI_INPUT_HEAD_CHARS - 5);
    const middlePad = 'm'.repeat(3000);
    const tailPad = 'z'.repeat(AI_INPUT_TAIL_CHARS - 5);
    const content = `${headPad}${headSecret}${middlePad}${tailSecret}${tailPad}`;
    const headSecretStart = headPad.length;
    const tailSecretStart = headPad.length + headSecret.length + middlePad.length;
    const seenContentLengths: number[] = [];
    const vault = new PlaceholderVault();
    try {
      const built = await buildAiSafeEvent(
        makeEvent({ content }),
        {
          id: 'overlap-spy',
          detect(text) {
            if (text.length > 500) seenContentLengths.push(text.length);
            const spans = [];
            for (const secret of [headSecret, tailSecret]) {
              const idx = text.indexOf(secret);
              if (idx !== -1) {
                spans.push({
                  start: idx,
                  end: idx + secret.length,
                  value: secret,
                  type: 'PHONE' as const,
                  ruleId: 'phone',
                  ruleKey: 'phone',
                  sortOrder: 0,
                });
              }
            }
            return spans;
          },
        },
        vault,
        { headChars: AI_INPUT_HEAD_CHARS, tailChars: AI_INPUT_TAIL_CHARS, overlapChars: 200 },
      );

      // Only scanned 3400-char head + 1000-char tail, never the full ~10KB string.
      expect(seenContentLengths.sort((a, b) => a - b)).toEqual([1000, 3400]);
      // Neither cross-boundary secret leaked into outbound text.
      expect(built.aiSafeEvent.content).not.toContain(headSecret);
      expect(built.aiSafeEvent.content).not.toContain(tailSecret);
      expect(built.aiSafeEvent.content).toContain('{{PHONE_');
      // Audit emits a single unified content report with exact original offsets.
      const contentReports = built.reports.filter((report) => report.field === 'content');
      expect(contentReports).toHaveLength(1);
      expect(contentReports[0]?.spans.map((span) => [span.start, span.end])).toEqual([
        [headSecretStart, headSecretStart + headSecret.length],
        [tailSecretStart, tailSecretStart + tailSecret.length],
      ]);
    } finally {
      vault.destroy();
    }
  });

  it('never splits a placeholder token inside truncateForAi', () => {
    const token = '{{EMAIL_0123456789ab}}';
    const text = `${'a'.repeat(AI_INPUT_HEAD_CHARS - 6)}${token}${'b'.repeat(2000)}`;
    const truncated = truncateForAi(text);
    expect(truncated).toContain(token);
  });

  it('shares a single redaction pass and Vault when Layer 1 falls through to Layer 2', async () => {
    const dispatched: PushDispatchRequest[] = [];
    const seenBodies: Array<{ url: string; body: string }> = [];
    let detectorRunsForContent = 0;
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      gateway: createFakeGateway(dispatched),
      fetchImpl: (input, init) => {
        const url = urlText(input);
        seenBodies.push({
          url,
          body: typeof init?.body === 'string' ? init.body : '',
        });
        if (url.endsWith('/systemone')) {
          return Promise.resolve(systemOneJsonResponse({ verify: 0.05, kind: 'other' }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      shouldNotify: true,
                      urgency: 'normal',
                      category: 'other',
                      title: 'Summary',
                      summary: 'Checked',
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      },
    });
    try {
      seedReadyChatAi(runtime);
      setSystemOneConfig(
        runtime.db,
        { baseUrl: 'https://api.typesafe.ai/v1', apiKey: 'ts_key' },
        runtime.secrets.encryptKey,
        NOW_MS,
      );
      qualifySystemOne(runtime);
      setSystemOneConfig(runtime.db, { enabled: true }, runtime.secrets.encryptKey, NOW_MS);
      createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'Mail',
          targetChannelAlias: 'alerts',
          mode: 'ai_organize',
        }),
        NOW_MS,
      );

      const baseDetector = runtime.resolveAiDetector();
      const secretEmail = 'owner@linear.example';
      const spyDetector = {
        id: 'counting',
        detect(text: string) {
          if (text.includes(secretEmail)) detectorRunsForContent += 1;
          return baseDetector.detect(text);
        },
      };

      const res = await runEventProcessor(
        {
          db: runtime.db,
          secrets: runtime.secrets,
          logger: runtime.logger,
          now: () => NOW_MS,
          gateway: createFakeGateway(dispatched),
          classifyFastPath: (evt, opts) =>
            classifyEventWithSystemOne(
              evt,
              getSystemOneConfig(runtime.db, runtime.secrets.encryptKey),
              {
                detector: spyDetector,
                fetchImpl: runtime.fetchImpl,
                now: () => NOW_MS,
                retainRedaction: opts?.retainRedaction,
              },
            ),
          analyzeEvent: (evt, opts) =>
            runAiPipeline(runtime.db, {
              event: evt,
              encryptKey: runtime.secrets.encryptKey,
              policy: opts?.policy,
              promptPolicy: opts?.promptPolicy,
              fetchImpl: runtime.fetchImpl,
              detector: spyDetector,
              preparedRedaction: opts?.preparedRedaction,
              now: () => NOW_MS,
            }),
        },
        makeEvent({
          eventId: 'evt-shared',
          idempotencyKey: 'idem-shared',
          sender: { name: 'Linear', address: 'noreply@linear.example' },
          title: 'Sign-in verification',
          content: `Use alphanumeric verification code AB12-CD99 or contact ${secretEmail}.`,
        }),
        { origin: 'internal', sourceKey: 'inbox', receivedAt: '2026-12-21T08:00:01.000Z' },
      );

      expect(res.status).toBe('dispatched');
      expect(seenBodies.map((entry) => entry.url)).toEqual([
        'https://api.typesafe.ai/v1/systemone',
        'https://chat.example.test/v1/chat/completions',
      ]);
      // Shared redaction scanned the content exactly once across Layer 1 and Layer 2.
      expect(detectorRunsForContent).toBe(1);
      // Both external layers received the exact same placeholder token and never the raw email.
      const placeholderRe = /\{\{EMAIL_[0-9a-f]{12}\}\}/;
      const l1Token = seenBodies[0]?.body.match(placeholderRe)?.[0];
      const l2Token = seenBodies[1]?.body.match(placeholderRe)?.[0];
      expect(l1Token).toBeTruthy();
      expect(l2Token).toBe(l1Token);
      expect(seenBodies[0]?.body).not.toContain(secretEmail);
      expect(seenBodies[1]?.body).not.toContain(secretEmail);
    } finally {
      runtime.close();
    }
  });
});

describe('three-tier fast-path routing pipeline', () => {
  it('Layer 0 delivers trusted OTP immediately without calling System One or Chat AI', async () => {
    const dispatched: PushDispatchRequest[] = [];
    let externalCalls = 0;
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      gateway: createFakeGateway(dispatched),
      fetchImpl: () => {
        externalCalls += 1;
        return Promise.reject(new Error('should not call external APIs'));
      },
    });
    try {
      seedReadyChatAi(runtime);
      createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'Mail',
          targetChannelAlias: 'alerts',
          mode: 'ai_organize',
        }),
        NOW_MS,
      );
      const res = await runtime.processEvent(makeEvent(), {
        origin: 'internal',
        sourceKey: 'inbox',
        receivedAt: '2026-12-21T08:00:01.000Z',
      });

      expect(res.status).toBe('dispatched');
      expect(externalCalls).toBe(0);
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]?.content).toContain('654321');
      expect(dispatched[0]?.urgency).toBe('high');
      const audit = findEventAudit(runtime.db, res.auditId);
      expect(audit?.ai.status).toBe('skipped');
      expect(audit?.ai.fallbackApplied).toBe(false);
      expect(audit?.ai.externalRequestMade).toBe(false);
      expect(audit?.ai.fastPath).toEqual({
        layer: 'local',
        matched: true,
        reason: 'trusted_otp',
        latencyMs: 0,
      });
      const listed = listEventAudits(runtime.db, { limit: 10, offset: 0 });
      expect(listed.items[0]?.fastPathMatched).toBe(true);
      expect(listed.items[0]?.fastPathLayer).toBe('local');
    } finally {
      runtime.close();
    }
  });

  it('Layer 1 bypasses Chat AI on high-confidence verify link and falls through on low confidence or error', async () => {
    const dispatched: PushDispatchRequest[] = [];
    const calls: string[] = [];
    let nextSystemOne: () => Response | Promise<Response> = () =>
      systemOneJsonResponse({ verify: 0.97, kind: 'verify_link' });
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      gateway: createFakeGateway(dispatched),
      fetchImpl: (input) => {
        const url = urlText(input);
        calls.push(url);
        if (url.endsWith('/systemone')) return Promise.resolve(nextSystemOne());
        return Promise.resolve(
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      shouldNotify: true,
                      urgency: 'normal',
                      category: 'other',
                      title: 'AI Summary',
                      summary: 'Handled by Chat AI',
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      },
    });
    try {
      seedReadyChatAi(runtime);
      setSystemOneConfig(
        runtime.db,
        {
          baseUrl: 'https://api.typesafe.ai/v1',
          apiKey: 'ts_key',
        },
        runtime.secrets.encryptKey,
        NOW_MS,
      );
      qualifySystemOne(runtime);
      setSystemOneConfig(runtime.db, { enabled: true }, runtime.secrets.encryptKey, NOW_MS);
      createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'Mail',
          targetChannelAlias: 'alerts',
          mode: 'ai_organize',
        }),
        NOW_MS,
      );

      // 1) High-confidence verify link -> skips Chat AI
      const fastRes = await runtime.processEvent(
        makeEvent({
          eventId: 'evt-link',
          idempotencyKey: 'idem-link',
          title: 'Sign in to Linear',
          content: 'Click https://linear.example/auth/magic to sign in.',
        }),
        { origin: 'internal', sourceKey: 'inbox', receivedAt: '2026-12-21T08:00:01.000Z' },
      );
      expect(fastRes.status).toBe('dispatched');
      expect(calls).toEqual(['https://api.typesafe.ai/v1/systemone']);
      expect(dispatched[0]?.content).toContain('https://linear.example/auth/magic');
      const fastAudit = findEventAudit(runtime.db, fastRes.auditId);
      expect(fastAudit?.ai.fastPath?.layer).toBe('systemone');
      expect(fastAudit?.ai.fastPath?.matched).toBe(true);
      expect(fastAudit?.ai.fallbackApplied).toBe(false);

      // 2) Signal-free event skips System One completely and goes straight to Chat AI
      calls.length = 0;
      const skipRes = await runtime.processEvent(
        makeEvent({
          eventId: 'evt-skip-l1',
          idempotencyKey: 'idem-skip-l1',
          title: 'Weekly update',
          content: 'Here is your weekly summary.',
        }),
        { origin: 'internal', sourceKey: 'inbox', receivedAt: '2026-12-21T08:00:02.000Z' },
      );
      expect(skipRes.status).toBe('dispatched');
      expect(calls).toEqual(['https://chat.example.test/v1/chat/completions']);
      const skipAudit = findEventAudit(runtime.db, skipRes.auditId);
      expect(skipAudit?.ai.fastPath).toEqual({
        layer: 'local',
        matched: false,
        reason: 'no_instant_signal',
        latencyMs: 0,
      });

      // 3) Upstream error on escalated event -> fail-open to Layer 2 Chat AI
      calls.length = 0;
      nextSystemOne = () => new Response('upstream error', { status: 503 });
      const fallbackRes = await runtime.processEvent(
        makeEvent({
          eventId: 'evt-fallback',
          idempotencyKey: 'idem-fallback',
          title: 'Sign in to Linear',
          content: 'Click https://linear.example/auth/magic to sign in.',
        }),
        { origin: 'internal', sourceKey: 'inbox', receivedAt: '2026-12-21T08:00:02.500Z' },
      );
      expect(fallbackRes.status).toBe('dispatched');
      expect(calls).toEqual([
        'https://api.typesafe.ai/v1/systemone',
        'https://chat.example.test/v1/chat/completions',
      ]);
      const fallbackAudit = findEventAudit(runtime.db, fallbackRes.auditId);
      expect(fallbackAudit?.ai.status).toBe('ok');
      expect(fallbackAudit?.ai.fastPath?.matched).toBe(false);
      expect(fallbackAudit?.ai.fastPath?.error).toContain('503');
      expect(dispatched[2]?.content).toContain('Handled by Chat AI');

      // 4) routeSecurityAlerts: false skips System One for pure security alerts
      calls.length = 0;
      nextSystemOne = () => systemOneJsonResponse({ security: 0.99, kind: 'security_alert' });
      setSystemOneConfig(
        runtime.db,
        { routeSecurityAlerts: false },
        runtime.secrets.encryptKey,
        NOW_MS,
      );
      const secRes = await runtime.processEvent(
        makeEvent({
          eventId: 'evt-sec-off',
          idempotencyKey: 'idem-sec-off',
          title: '新设备登录提醒',
          content: '检测到您的账号在陌生设备登录。',
        }),
        { origin: 'internal', sourceKey: 'inbox', receivedAt: '2026-12-21T08:00:02.800Z' },
      );
      expect(secRes.status).toBe('dispatched');
      expect(calls).toEqual(['https://chat.example.test/v1/chat/completions']);
      expect(findEventAudit(runtime.db, secRes.auditId)?.ai.fastPath).toEqual({
        layer: 'local',
        matched: false,
        reason: 'no_instant_signal',
        latencyMs: 0,
      });

      // 5) Rule explicitly excluding verification skips fast-path and calls Chat AI directly
      calls.length = 0;
      nextSystemOne = () => systemOneJsonResponse({ verify: 0.99, kind: 'otp_code' });
      createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'No verify',
          priority: 1,
          stopOnMatch: false,
          targetChannelAlias: 'filtered',
          mode: 'ai_filter',
          conditions: { aiExcludedCategories: ['verification'] },
        }),
        NOW_MS,
      );
      await runtime.processEvent(makeEvent({ eventId: 'evt-excl', idempotencyKey: 'idem-excl' }), {
        origin: 'internal',
        sourceKey: 'inbox',
        receivedAt: '2026-12-21T08:00:03.000Z',
      });
      expect(calls).toEqual(['https://chat.example.test/v1/chat/completions']);
    } finally {
      runtime.close();
    }
  });
});

describe('/api/systemone admin routes', () => {
  it('defaults Layer 0 and security alerts ON, blocks unprobed/keyless Layer 1, and skips external /test calls when off', async () => {
    let externalCalls = 0;
    let seenTestBody = '';
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: (input, init) => {
        const url = urlText(input);
        externalCalls += 1;
        if (url.endsWith('/systemone')) {
          seenTestBody = typeof init?.body === 'string' ? init.body : '';
          return Promise.resolve(systemOneJsonResponse({ verify: 0.96, kind: 'verify_link' }));
        }
        return Promise.reject(new Error(`unexpected fetch: ${url}`));
      },
    });
    try {
      const app = createTestAdminApp(runtime);
      const cookie = adminCookieHeader(NOW_MS);

      // 1) Defaults: security alerts ON; System One OFF & untested
      const getRes = await app.request('/api/systemone', { headers: { cookie } });
      expect(getRes.status).toBe(200);
      const initial = (await getRes.json()) as { ok: boolean; settings: SystemOneSettingsView };
      expect(initial.settings.routeSecurityAlerts).toBe(true);
      expect(initial.settings.enabled).toBe(false);
      expect(initial.settings.testState).toBe('untested');
      expect(initial.settings.qualified).toBe(false);

      // 2) Cannot enable remote Layer 1 without API key
      const keylessEnable = await app.request('/api/systemone', {
        method: 'PUT',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });
      expect(keylessEnable.status).toBe(409);

      // 3) /probe and /test make ZERO external requests before API key / qualification
      const keylessProbe = await app.request('/api/systemone/probe', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(keylessProbe.status).toBe(200);
      const keylessProbeJson = (await keylessProbe.json()) as { available: boolean };
      expect(keylessProbeJson.available).toBe(false);
      const offTest = await app.request('/api/systemone/test', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Cert expiring', content: 'Please renew your cert.' }),
      });
      expect(offTest.status).toBe(200);
      const offTestJson = (await offTest.json()) as {
        layer: string;
        skippedSystemOne?: boolean;
        skipReason?: string;
      };
      expect(offTestJson.layer).toBe('none');
      expect(offTestJson.skippedSystemOne).toBe(true);
      expect(offTestJson.skipReason).toBe('disabled');
      expect(externalCalls).toBe(0);

      // 4) Layer 0 still matches locally while Layer 1 is off
      const localTest = await app.request('/api/systemone/test', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Login verification',
          content: 'Your verification code is 482913.',
        }),
      });
      const localJson = (await localTest.json()) as {
        layer: string;
        matched: boolean;
        reason?: string;
      };
      expect(localJson).toMatchObject({ layer: 'local', matched: true, reason: 'trusted_otp' });
      expect(externalCalls).toBe(0);

      // 5) Save credentials (still disabled until probe passes), then probe -> enable
      const saveRes = await app.request('/api/systemone', {
        method: 'PUT',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          baseUrl: 'https://api.typesafe.ai/v1',
          model: 'jev-latest',
          apiKey: 'ts_secret_value',
          proxyMode: 'custom',
          proxyUrl: 'http://user:pass@127.0.0.1:7891',
        }),
      });
      expect(saveRes.status).toBe(200);
      const saveJson = (await saveRes.json()) as { ok: boolean; settings: SystemOneSettingsView };
      expect(saveJson.settings.hasApiKey).toBe(true);
      expect(saveJson.settings.proxyUrl).toBe('http://***@127.0.0.1:7891');
      expect(saveJson.settings.qualified).toBe(false);
      expect(JSON.stringify(saveJson)).not.toContain('ts_secret_value');
      expect(JSON.stringify(saveJson)).not.toContain('user:pass');

      const stored = readSetting(runtime.db, SYSTEM_ONE_SETTING_KEY) as Record<string, unknown>;
      expect(stored.apiKeyEnc).toBeString();
      expect(stored.apiKeyEnc).not.toContain('ts_secret_value');
      expect(stored.proxyUrl).toBeString();
      expect(stored.proxyUrl as string).toStartWith('enc:');

      const unprobedEnable = await app.request('/api/systemone', {
        method: 'PUT',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });
      expect(unprobedEnable.status).toBe(409);

      const probeRes = await app.request('/api/systemone/probe', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(probeRes.status).toBe(200);
      const probeJson = (await probeRes.json()) as {
        available: boolean;
        persisted: boolean;
        settings: SystemOneSettingsView;
      };
      expect(probeJson.available).toBe(true);
      expect(probeJson.persisted).toBe(true);
      expect(probeJson.settings.testState).toBe('passed');
      expect(probeJson.settings.qualified).toBe(true);

      const enableRes = await app.request('/api/systemone', {
        method: 'PUT',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          instantVerifyThreshold: 0.9,
          proxyUrl: 'http://***@127.0.0.1:7891',
        }),
      });
      expect(enableRes.status).toBe(200);
      const afterEnable = getSystemOneConfig(runtime.db, runtime.secrets.encryptKey);
      expect(afterEnable.enabled).toBe(true);
      expect(afterEnable.apiKey).toBe('ts_secret_value');
      expect(afterEnable.proxyUrl).toBe('http://user:pass@127.0.0.1:7891');
      expect(afterEnable.instantVerifyThreshold).toBe(0.9);

      // Interactive /test masks sensitive values before calling external Layer 1
      const testRes = await app.request('/api/systemone/test', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Sign in to Linear',
          content: 'Click https://linear.example/magic-login to sign in as user@linear.example.',
        }),
      });
      expect(testRes.status).toBe(200);
      const testJson = (await testRes.json()) as {
        layer: string;
        matched: boolean;
        redactionTypes: string[];
      };
      expect(testJson.layer).toBe('systemone');
      expect(testJson.matched).toBe(true);
      expect(testJson.redactionTypes).toContain('EMAIL');
      expect(seenTestBody).not.toContain('user@linear.example');
      expect(seenTestBody).toContain('{{EMAIL_');

      // Non-instant message is filtered locally without calling System One
      const callsBeforeSkip = externalCalls;
      const skippedRes = await app.request('/api/systemone/test', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Weekly digest',
          content: 'Here is your weekly project summary.',
        }),
      });
      expect(skippedRes.status).toBe(200);
      expect(await skippedRes.json()).toMatchObject({
        layer: 'local',
        matched: false,
        reason: 'no_instant_signal',
        skippedSystemOne: true,
        skipReason: 'local_filtered',
      });
      expect(externalCalls).toBe(callsBeforeSkip);

      // Clearing API key invalidates probe qualification and auto-disables System One
      const clearRes = await app.request('/api/systemone', {
        method: 'PUT',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ clearApiKey: true }),
      });
      expect(clearRes.status).toBe(200);
      const cleared = getSystemOneConfig(runtime.db, runtime.secrets.encryptKey);
      expect(cleared.apiKey).toBeNull();
      expect(cleared.enabled).toBe(false);
      expect(cleared.testState).toBe('stale');
      expect(cleared.qualified).toBe(false);
    } finally {
      runtime.close();
    }
  });
});
