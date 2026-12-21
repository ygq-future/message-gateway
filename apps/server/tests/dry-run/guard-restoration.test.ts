import { describe, expect, it } from 'bun:test';
import type { Hono } from 'hono';
import { createAiProvider, setAiMasterSwitch } from '../../src/ai/providers';
import type { FetchLike } from '../../src/ai/types';
import type { WebhookHubRuntime } from '../../src/runtime';
import type { DetectedSpan, RedactionDetector } from '../../src/redaction/types';
import { createRoutingRule } from '../../src/routing/store';
import { routingRuleInputSchema } from '../../src/routing/types';
import {
  adminCookieHeader,
  createTestAdminApp,
  createTestRuntime,
  FakeGuardController,
  qualifyAiProvider,
  seedQualifiedAiProvider,
  seedSource,
} from '../testing';

const NOW_MS = 1_700_000_000_000;
const NAME = '张伟';
const ADDRESS = '北京市朝阳区建国路88号';

interface DryRunResponse {
  ok: boolean;
  stages: {
    redaction: {
      aiSafePayload: { content: string } | null;
      reports: Array<{ field: string; spans: Array<{ ruleKey: string }> }>;
    };
    ai: { status: string; output: { summary: string } | null; error?: string | null };
    routing: { previews: Array<{ wouldDispatch: boolean; content?: string }> };
  };
  restoration: {
    summary: { text: string; corrupted: string[] } | null;
  };
}

function contextualSpans(text: string): DetectedSpan[] {
  const spans: DetectedSpan[] = [];
  for (const [needle, type] of [
    [NAME, 'NAME'],
    [ADDRESS, 'ADDRESS'],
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

class CountingGuardDetector implements RedactionDetector {
  readonly id = 'astrlink-guard';
  calls = 0;
  detect(text: string): Promise<DetectedSpan[]> {
    this.calls += 1;
    return Promise.resolve(contextualSpans(text));
  }
}

function adminHeaders(): Record<string, string> {
  return {
    'content-type': 'application/json',
    cookie: adminCookieHeader(NOW_MS),
  };
}

async function requestDryRun(app: Hono, body: unknown): Promise<DryRunResponse> {
  const response = await app.request('/api/dry-run', {
    method: 'POST',
    headers: adminHeaders(),
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as DryRunResponse;
}

function seedHarness(runtime: WebhookHubRuntime): void {
  seedSource(runtime, {
    key: 'android-sms',
    name: 'Android SMS',
    sourceType: 'sms',
    auth: { type: 'none' },
    trustedInternal: true,
    adapter: { type: 'generic_json', mapping: { contentPath: 'text' } },
  });
  createRoutingRule(
    runtime.db,
    routingRuleInputSchema.parse({
      name: 'Alert route',
      targetChannelAlias: 'alerts',
      messageTemplate: '{{ai.summary}}',
    }),
    NOW_MS,
  );
}

const RAW_BODY = JSON.stringify({ text: `${NAME} 住在${ADDRESS}，请尽快回电` });

describe('Dry-Run AstrLink Guard integration', () => {
  it('shows model-masked contextual spans and their reversible restoration', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      guard: new FakeGuardController({
        detector: new ContextualGuardDetector(),
        state: 'ready',
        installed: true,
      }),
    });
    try {
      seedHarness(runtime);
      const app = createTestAdminApp(runtime);

      const result = await requestDryRun(app, {
        sourceKey: 'android-sms',
        rawBody: RAW_BODY,
        aiMode: 'mock',
      });

      const safeContent = result.stages.redaction.aiSafePayload?.content;
      if (!safeContent) throw new Error('Missing simulated AI payload');
      expect(safeContent).not.toContain(NAME);
      expect(safeContent).not.toContain(ADDRESS);
      expect(safeContent).toContain('{{NAME_');
      expect(safeContent).toContain('{{ADDRESS_');

      const ruleKeys = result.stages.redaction.reports.flatMap((report) =>
        report.spans.map((span) => span.ruleKey),
      );
      expect(ruleKeys).toContain('astrlink:NAME');
      expect(ruleKeys).toContain('astrlink:ADDRESS');

      expect(result.stages.ai.status).toBe('ok');
      expect(result.restoration.summary?.text).toContain(NAME);
      expect(result.restoration.summary?.text).toContain(ADDRESS);
      expect(result.stages.routing.previews[0]?.content).toContain(NAME);
    } finally {
      runtime.close();
    }
  });

  it('flags corrupted model placeholders instead of dispatching a mangled push', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      guard: new FakeGuardController({
        detector: new ContextualGuardDetector(),
        state: 'ready',
        installed: true,
      }),
    });
    try {
      seedHarness(runtime);
      const app = createTestAdminApp(runtime);

      const result = await requestDryRun(app, {
        sourceKey: 'android-sms',
        rawBody: RAW_BODY,
        aiMode: 'mock',
        mockPatch: { summary: '{{NAME_deadbeef}}' },
      });

      expect(result.stages.ai.status).toBe('corrupted_placeholder');
      expect(result.restoration.summary?.corrupted).toHaveLength(1);
      expect(result.stages.ai.output).toBeNull();
    } finally {
      runtime.close();
    }
  });

  it('leaves contextual text alone when the guard is not installed', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedHarness(runtime);
      const app = createTestAdminApp(runtime);

      const result = await requestDryRun(app, {
        sourceKey: 'android-sms',
        rawBody: RAW_BODY,
        aiMode: 'mock',
      });

      const safeContent = result.stages.redaction.aiSafePayload?.content;
      if (!safeContent) throw new Error('Missing simulated AI payload');
      expect(safeContent).toContain(NAME);
      expect(safeContent).toContain(ADDRESS);
      expect(safeContent).not.toContain('{{NAME_');
      const ruleKeys = result.stages.redaction.reports.flatMap((report) =>
        report.spans.map((span) => span.ruleKey),
      );
      expect(ruleKeys.some((key) => key.startsWith('astrlink:'))).toBe(false);
    } finally {
      runtime.close();
    }
  });

  it('does not run the model when the Dry-Run skips the AI stage', async () => {
    const detector = new CountingGuardDetector();
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      guard: new FakeGuardController({ detector, state: 'ready', installed: true }),
    });
    try {
      seedHarness(runtime);
      const app = createTestAdminApp(runtime);

      const result = await requestDryRun(app, {
        sourceKey: 'android-sms',
        rawBody: RAW_BODY,
        aiMode: 'skip',
      });

      expect(result.stages.ai.status).toBe('skipped');
      expect(result.stages.redaction.aiSafePayload).toBeNull();
      expect(detector.calls).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('blocks live AI when no qualified provider is configured and keeps the model idle', async () => {
    const detector = new CountingGuardDetector();
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      guard: new FakeGuardController({ detector, state: 'ready', installed: true }),
    });
    try {
      seedHarness(runtime);
      const app = createTestAdminApp(runtime);

      const response = await app.request('/api/dry-run', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          sourceKey: 'android-sms',
          rawBody: RAW_BODY,
          aiMode: 'live',
        }),
      });

      expect(response.status).toBe(409);
      const body = (await response.json()) as { code?: string };
      expect(body.code).toBe('ai_not_ready');
      expect(detector.calls).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('surfaces an unreadable live provider once and keeps the model idle', async () => {
    const detector = new CountingGuardDetector();
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      guard: new FakeGuardController({ detector, state: 'ready', installed: true }),
      fetchImpl: () => Promise.resolve(new Response('must not be called', { status: 500 })),
    });
    try {
      seedHarness(runtime);
      // Encrypted with a foreign key so resolution throws, exactly like a corrupted row.
      const unreadable = createAiProvider(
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
        'x'.repeat(64),
        NOW_MS,
      );
      qualifyAiProvider(runtime, unreadable.id, NOW_MS);
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      const app = createTestAdminApp(runtime);

      const result = await requestDryRun(app, {
        sourceKey: 'android-sms',
        rawBody: RAW_BODY,
        aiMode: 'live',
      });

      expect(result.stages.ai.status).toBe('provider_error');
      expect(result.stages.ai.error).toContain('AI provider configuration is unreadable');
      expect(result.stages.redaction.aiSafePayload).toBeNull();
      expect(detector.calls).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('runs the model exactly once when live AI has an active provider', async () => {
    const aiTexts: string[] = [];
    const fetchImpl: FetchLike = (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (!url.endsWith('/chat/completions')) {
        return Promise.resolve(new Response('not found', { status: 404 }));
      }
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        messages: Array<{ content: string }>;
      };
      const payload = JSON.parse(body.messages[1]?.content ?? '{}') as { text?: string };
      const text = payload.text ?? '';
      aiTexts.push(text);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    shouldNotify: true,
                    urgency: 'normal',
                    category: 'test',
                    summary: text,
                    reason: 'echo',
                    tags: [],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    };
    const detector = new CountingGuardDetector();
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      guard: new FakeGuardController({ detector, state: 'ready', installed: true }),
      fetchImpl,
    });
    try {
      seedHarness(runtime);
      seedQualifiedAiProvider(runtime, { timeoutMs: 2000 }, { enableMaster: true, nowMs: NOW_MS });
      const app = createTestAdminApp(runtime);

      const result = await requestDryRun(app, {
        sourceKey: 'android-sms',
        rawBody: RAW_BODY,
        aiMode: 'live',
      });

      expect(result.stages.ai.status).toBe('ok');
      expect(detector.calls).toBe(1);
      expect(aiTexts).toHaveLength(1);
      expect(aiTexts[0]).toContain('{{NAME_');
      expect(aiTexts[0]).not.toContain(NAME);
      expect(result.restoration.summary?.text).toContain(NAME);
    } finally {
      runtime.close();
    }
  });
});
