import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import { createAiProvider, setAiMasterSwitch } from '../ai/providers';
import type { FetchLike } from '../ai/types';
import { listEventAudits } from '../audit/store';
import { createRoutingRule } from '../routing/store';
import { routingRuleInputSchema } from '../routing/types';
import {
  adminCookieHeader,
  createTestAdminApp,
  createTestRuntime,
  seedSource,
  TEST_ENCRYPT_KEY,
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

function seedRule(runtime: ReturnType<typeof createTestRuntime>, overrides = {}) {
  return createRoutingRule(
    runtime.db,
    routingRuleInputSchema.parse({
      name: 'Alert route',
      targetChannelAlias: 'alerts',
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
      aiSafePayload: { content: string };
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
      previews: Array<{ wouldDispatch: boolean; content?: string }>;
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
  it('returns all five stages with char-level redaction spans and zero side effects', async () => {
    let fetchCalls = 0;
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => {
        fetchCalls += 1;
        return Promise.resolve(new Response('not found', { status: 404 }));
      },
      gatewayBaseUrl: 'http://gateway.test',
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
      expect(result.stages.redaction.aiSafePayload.content).not.toContain('654321');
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

  it('runs live AI and reports the placeholder-safe payload plus restoration spans', async () => {
    const aiCalls: number[] = [];
    const fetchImpl: FetchLike = (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (!url.endsWith('/chat/completions')) {
        return Promise.resolve(new Response('gateway must not be called', { status: 500 }));
      }
      aiCalls.push(1);
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        messages: Array<{ content: string }>;
      };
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
      const before = listEventAudits(runtime.db, { limit: 10, offset: 0 }).total;
      const app = createTestAdminApp(runtime);

      const result = await requestDryRun(app, {
        sourceKey: 'android-sms',
        rawBody: JSON.stringify({ text: 'Your verification code is 654321' }),
        aiMode: 'live',
      });

      expect(aiCalls).toHaveLength(1);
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

  it('skips live AI without any outbound call when the global switch is off', async () => {
    let aiCalls = 0;
    const fetchImpl: FetchLike = () => {
      aiCalls += 1;
      return Promise.resolve(new Response('must not be called', { status: 500 }));
    };
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      seedSourceWith(runtime);
      seedRule(runtime);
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
      setAiMasterSwitch(runtime.db, false, NOW_MS);
      const app = createTestAdminApp(runtime);

      const result = await requestDryRun(app, {
        sourceKey: 'android-sms',
        rawBody: JSON.stringify({ text: 'Your verification code is 654321' }),
        aiMode: 'live',
      });

      expect(result.stages.ai.status).toBe('skipped');
      expect(result.stages.ai.externalRequestMade).toBe(false);
      expect(result.stages.ai.error).toContain('master switch');
      expect(aiCalls).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('imports a retained audit payload and warns when only the redacted snapshot exists', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => Promise.resolve(new Response('not found', { status: 404 })),
    });
    try {
      seedSourceWith(runtime, { retainRawPayload: true, rawRetentionDays: 7 });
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

  it('falls back to the redacted snapshot for audits without a raw payload', async () => {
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
      expect(imported.stages.normalized.event.content).not.toContain('654321');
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
});
