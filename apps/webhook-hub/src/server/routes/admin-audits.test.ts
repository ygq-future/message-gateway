import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import { createAiProvider, setAiMasterSwitch } from '../ai/providers';
import type { FetchLike } from '../ai/types';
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

function headers(): Record<string, string> {
  return {
    'content-type': 'application/json',
    cookie: adminCookieHeader(NOW_MS),
  };
}

function makeEvent(sourceKey: string, content: string): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: `evt-${sourceKey}`,
    idempotencyKey: `idem-${sourceKey}`,
    sourceType: 'sms',
    sourceKey,
    occurredAt: '2026-12-11T01:00:00.000Z',
    receivedAt: '2026-12-11T01:00:01.000Z',
    sender: { address: '+10086', name: 'Bank' },
    title: '',
    content,
    tags: [],
    metadata: {},
  });
}

const fetchImpl: FetchLike = (input, init) => {
  const url = input instanceof Request ? input.url : input.toString();
  if (url.endsWith('/chat/completions')) {
    return Promise.resolve(
      jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                shouldNotify: false,
                urgency: 'low',
                category: 'noise',
                summary: '',
                reason: 'noise',
                tags: [],
              }),
            },
          },
        ],
        usage: { total_tokens: 4 },
      }),
    );
  }
  if (url.endsWith('/internal/v1/dispatch')) {
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      dispatchId?: string;
      channelAlias?: string;
    };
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

interface AuditListEnvelope {
  items: Array<{ id: string; sourceKey: string; status: string; aiStatus: string }>;
  total: number;
  limit: number;
  offset: number;
}

interface AuditDetailEnvelope {
  audit: {
    id: string;
    status: string;
    ingress: { headers: Record<string, string> };
    normalized: { event: { content: string } };
    redaction: { totalHits: number };
    ai: { status: string };
    routing: { routes: Array<{ channelAlias: string; status: string }> };
  };
}

describe('audit admin API', () => {
  it('filters, paginates and returns full 5-stage detail', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      seedSource(runtime, {
        key: 'sms-fast',
        name: 'Fast SMS',
        sourceType: 'sms',
        auth: { type: 'none' },
        trustedInternal: true,
        adapter: { type: 'generic_json', mapping: { contentPath: 'text' } },
      });
      seedSource(runtime, {
        key: 'sms-ai',
        name: 'AI SMS',
        sourceType: 'sms',
        auth: { type: 'none' },
        trustedInternal: true,
        adapter: { type: 'generic_json', mapping: { contentPath: 'text' } },
      });
      createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'Fast route',
          targetChannelAlias: 'alerts',
          messageTemplate: '{{event.content}}',
          aiPolicy: 'skip_fast_path',
        }),
        NOW_MS,
      );
      createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'AI route',
          targetChannelAlias: 'digest',
          messageTemplate: '{{ai.summary}}',
          conditions: { sourceKeys: ['sms-ai'] },
        }),
        NOW_MS,
      );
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

      const dispatched = await runtime.processEvent(makeEvent('sms-fast', 'Your code is 654321'), {
        origin: 'hook',
        sourceKey: 'sms-fast',
        receivedAt: '2026-12-11T01:00:01.000Z',
        headers: { authorization: 'Bearer inbound-token' },
      });
      const suppressed = await runtime.processEvent(makeEvent('sms-ai', 'Weekly newsletter'), {
        origin: 'hook',
        sourceKey: 'sms-ai',
        receivedAt: '2026-12-11T01:00:01.000Z',
      });
      expect(dispatched.status).toBe('dispatched');
      expect(suppressed.status).toBe('suppressed');

      const app = createTestAdminApp(runtime);
      const bySource = await app.request('/api/audits?sourceKey=sms-fast', { headers: headers() });
      const sourceList = (await bySource.json()) as AuditListEnvelope;
      expect(sourceList.total).toBe(1);
      expect(sourceList.items[0]?.status).toBe('dispatched');

      const byStatus = await app.request('/api/audits?status=suppressed', { headers: headers() });
      const statusList = (await byStatus.json()) as AuditListEnvelope;
      expect(statusList.total).toBe(1);
      expect(statusList.items[0]?.sourceKey).toBe('sms-ai');

      const paged = await app.request('/api/audits?limit=1&offset=1', { headers: headers() });
      const page = (await paged.json()) as AuditListEnvelope;
      expect(page.total).toBe(2);
      expect(page.items).toHaveLength(1);
      expect(page.limit).toBe(1);
      expect(page.offset).toBe(1);

      const detailRes = await app.request(`/api/audits/${dispatched.auditId}`, {
        headers: headers(),
      });
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as AuditDetailEnvelope;
      expect(detail.audit.redaction.totalHits).toBeGreaterThan(0);
      expect(detail.audit.normalized.event.content).not.toContain('654321');
      expect(detail.audit.ingress.headers.authorization).toBe('[redacted]');
      expect(detail.audit.routing.routes[0]?.status).toBe('dispatched');
    } finally {
      runtime.close();
    }
  });
});
