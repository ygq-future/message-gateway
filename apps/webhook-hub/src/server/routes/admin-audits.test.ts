import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent, type MailDedupMatch } from '@mg/shared';
import type { FetchLike } from '../ai/types';
import { recordMailDuplicate, sanitizeAuditPreviewText } from '../audit/store';
import { createRoutingRule } from '../routing/store';
import { routingRuleInputSchema } from '../routing/types';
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
  items: Array<{
    id: string;
    sourceKey: string;
    status: string;
    aiStatus: string;
    subject: string;
    senderName: string | null;
    senderAddress: string | null;
    sourceMailbox: string | null;
    sourceFolder: string | null;
  }>;
  total: number;
  limit: number;
  offset: number;
}

interface AuditDetailEnvelope {
  audit: {
    id: string;
    status: string;
    ingress: { headers: Record<string, string> };
    normalized: {
      event: {
        content: string;
        title: string;
        sender: object;
        tags: string[];
        metadata: Record<string, unknown>;
      };
    };
    redaction: { totalHits: number };
    ai: { status: string };
    routing: {
      routes: Array<{ channelAlias: string; status: string }>;
      dedup?: MailDedupMatch;
    };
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
          conditions: { sourceKeys: ['sms-fast'] },
        }),
        NOW_MS,
      );
      createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'AI route',
          targetChannelAlias: 'digest',
          mode: 'ai_filter',
          messageTemplate: '{{ai.summary}}',
          conditions: { sourceKeys: ['sms-ai'] },
        }),
        NOW_MS,
      );
      seedQualifiedAiProvider(runtime, { timeoutMs: 2000 }, { enableMaster: true, nowMs: NOW_MS });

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

  it('records privacy-safe deduplicated mail audits and exposes them through filters', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const event = canonicalEventSchema.parse({
        schemaVersion: 1,
        eventId: 'evt-dedup-1',
        idempotencyKey: 'idem-dedup-1',
        sourceType: 'email',
        sourceKey: 'mail-work',
        occurredAt: '2026-12-11T01:00:00.000Z',
        receivedAt: '2026-12-11T01:00:01.000Z',
        sender: { address: 'sender@example.test', name: 'Sender' },
        title: 'Sensitive subject',
        content: 'Sensitive body with 654321',
        tags: ['email', '163'],
        metadata: {
          accountId: 'acct-2',
          folder: 'INBOX',
          bodyHashes: { exact: 'a'.repeat(64), normalized: 'b'.repeat(64) },
        },
      });
      const match: MailDedupMatch = {
        firstEventId: 'evt-original',
        firstAccountId: 'acct-1',
        accountId: 'acct-2',
        mode: 'normalized',
        scope: 'groups',
        groupName: 'Work',
        windowMinutes: 30,
        stripForwardHeaders: true,
      };

      const original = await runtime.processEvent(event, {
        origin: 'internal',
        sourceKey: event.sourceKey,
        receivedAt: event.receivedAt,
      });
      expect(original.status).toBe('unrouted');

      recordMailDuplicate(runtime.db, event, match, NOW_MS);
      recordMailDuplicate(runtime.db, event, match, NOW_MS + 1000);

      const app = createTestAdminApp(runtime);
      const listRes = await app.request('/api/audits?status=deduplicated&sourceKey=mail-work', {
        headers: headers(),
      });
      const list = (await listRes.json()) as AuditListEnvelope;
      expect(list.total).toBe(1);
      expect(list.items[0]?.status).toBe('deduplicated');
      expect(list.items[0]?.aiStatus).toBe('skipped');

      const byEventRes = await app.request('/api/audits?eventId=evt-dedup-1', {
        headers: headers(),
      });
      const byEvent = (await byEventRes.json()) as AuditListEnvelope;
      expect(byEvent.total).toBe(2);
      expect(byEvent.items.map((item) => item.status).sort()).toEqual(['deduplicated', 'unrouted']);

      const originalRes = await app.request(`/api/audits/${original.auditId}`, {
        headers: headers(),
      });
      const originalDetail = (await originalRes.json()) as AuditDetailEnvelope;
      expect(originalDetail.audit.status).toBe('unrouted');
      expect(originalDetail.audit.routing.dedup).toBeUndefined();

      const detailRes = await app.request(`/api/audits/${list.items[0]?.id}`, {
        headers: headers(),
      });
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as AuditDetailEnvelope;
      expect(detail.audit.status).toBe('deduplicated');
      expect(detail.audit.ai.status).toBe('skipped');
      expect(detail.audit.routing.routes).toEqual([]);
      expect(detail.audit.routing.dedup).toEqual(match);
      expect(detail.audit.normalized.event).toMatchObject({
        title: '',
        content: '',
        sender: {},
        tags: [],
        metadata: { accountId: 'acct-2' },
      });
      const serialized = JSON.stringify(detail.audit);
      expect(serialized).not.toContain('Sensitive subject');
      expect(serialized).not.toContain('Sensitive body');
      expect(serialized).not.toContain('a'.repeat(64));
      expect(serialized).not.toContain('b'.repeat(64));
    } finally {
      runtime.close();
    }
  });

  it('returns safe subject, sender and source metadata in the audit list', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      const event = canonicalEventSchema.parse({
        schemaVersion: 1,
        eventId: 'evt-mail-meta',
        idempotencyKey: 'idem-mail-meta',
        sourceType: 'email',
        sourceKey: 'mail-meta',
        occurredAt: '2026-12-11T01:00:00.000Z',
        receivedAt: '2026-12-11T01:00:01.000Z',
        sender: { name: 'Bank Alert', address: 'alice@example.com' },
        title: 'Login code 654321\nsecond line',
        content: 'Your code is 654321',
        tags: [],
        metadata: { accountName: 'Work Mail', folder: 'INBOX' },
      });
      await runtime.processEvent(event, {
        origin: 'hook',
        sourceKey: event.sourceKey,
        receivedAt: event.receivedAt,
        headers: {},
      });

      const app = createTestAdminApp(runtime);
      const listRes = await app.request('/api/audits?sourceKey=mail-meta', { headers: headers() });
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as AuditListEnvelope;
      expect(list.total).toBe(1);
      const item = list.items[0];
      expect(item?.subject).toContain('{{OTP_');
      expect(item?.subject).not.toContain('654321');
      expect(item?.subject).not.toContain('\n');
      expect(item?.senderName).toBe('Bank Alert');
      expect(item?.senderAddress).toContain('{{EMAIL_');
      expect(item?.senderAddress).not.toContain('alice@example.com');
      expect(item?.sourceMailbox).toBe('Work Mail');
      expect(item?.sourceFolder).toBe('INBOX');
      const serialized = JSON.stringify(list);
      expect(serialized).not.toContain('654321');
      expect(serialized).not.toContain('alice@example.com');
      expect(serialized).not.toContain('"content"');

      expect(sanitizeAuditPreviewText('a\u0000b\n\tc   d', 20)).toBe('a b c d');
      expect(sanitizeAuditPreviewText('x'.repeat(20), 10)).toBe('xxxxxxxxx…');
      expect(sanitizeAuditPreviewText(undefined, 10)).toBe('');
    } finally {
      runtime.close();
    }
  });

  it('correlates live Gateway deliveries into unified outcomes, filters by ?outcome=, and retries owned dead-letter deliveries', async () => {
    let gatewayJobStatus: 'pending' | 'dead_letter' | 'delivered' = 'pending';
    const retriedIds: string[] = [];
    const outcomeFetch: FetchLike = (input) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/internal/v1/dispatch')) {
        return Promise.resolve(
          jsonResponse(
            {
              ok: true,
              dispatchId: 'ignored-override',
              channelAlias: 'tg-me',
              acceptedCount: 1,
              deduplicatedCount: 0,
              deliveries: [
                {
                  bindingId: 'b1',
                  deliveryJobId: 'deliv-1',
                  providerType: 'telegram',
                  status: 'queued',
                },
              ],
            },
            202,
          ),
        );
      }
      if (url.includes('/internal/v1/deliveries?')) {
        const parsed = new URL(url);
        const dispatchIds = (parsed.searchParams.get('dispatchIds') ?? '')
          .split(',')
          .filter(Boolean);
        return Promise.resolve(
          jsonResponse({
            ok: true,
            deliveries: dispatchIds.map((dispatchId, idx) => ({
              id: `deliv-${idx + 1}`,
              dispatchId,
              eventId: 'evt-live-1',
              channelAlias: 'tg-me',
              bindingId: 'b1',
              providerAccountId: 'bot-1',
              providerAccountName: 'TG Bot',
              providerType: 'telegram',
              targetType: 'chat',
              targetId: '10001',
              targetLabel: 'Me',
              status: gatewayJobStatus,
              attemptCount: 1,
              maxAttempts: 5,
              nextAttemptAt: 0,
              lastError: gatewayJobStatus === 'dead_letter' ? 'Timeout' : null,
              lastErrorCode: gatewayJobStatus === 'dead_letter' ? 'ETIMEDOUT' : null,
              createdAt: '2026-12-16T00:00:00.000Z',
              updatedAt: '2026-12-16T00:00:01.000Z',
              deliveredAt: gatewayJobStatus === 'delivered' ? '2026-12-16T00:00:01.000Z' : null,
            })),
          }),
        );
      }
      if (url.endsWith('/internal/v1/deliveries/deliv-1/retry')) {
        retriedIds.push('deliv-1');
        return Promise.resolve(
          jsonResponse({ ok: true, delivery: { id: 'deliv-1', status: 'pending' } }),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    };

    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl: outcomeFetch });
    try {
      seedSource(runtime, {
        key: 'outcome-src',
        name: 'Outcome Source',
        sourceType: 'sms',
        auth: { type: 'none' },
        trustedInternal: true,
        adapter: { type: 'generic_json', mapping: { contentPath: 'text' } },
      });
      createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'Direct forward',
          mode: 'direct',
          targetChannelAliases: ['tg-me'],
          conditions: { sourceKeys: ['outcome-src'] },
        }),
        NOW_MS,
      );
      const processed = await runtime.processEvent(makeEvent('outcome-src', 'Build succeeded'), {
        origin: 'hook',
        sourceKey: 'outcome-src',
        receivedAt: '2026-12-16T00:00:00.000Z',
        headers: {},
      });

      const app = createTestAdminApp(runtime);

      // 1. Gateway pending -> dispatched (NEVER delivered!)
      const pendingList = (await (
        await app.request('/api/audits?outcome=dispatched', { headers: headers() })
      ).json()) as { items: Array<{ id: string; deliveryOutcome: { outcome: string } }> };
      expect(pendingList.items).toHaveLength(1);
      expect(pendingList.items[0]?.deliveryOutcome.outcome).toBe('dispatched');

      // 2. Gateway dead_letter -> failed + retry allowed for owned delivery
      gatewayJobStatus = 'dead_letter';
      const detailDead = (await (
        await app.request(`/api/audits/${processed.auditId}`, { headers: headers() })
      ).json()) as { deliveryOutcome: { outcome: string }; deliveries: Array<{ id: string }> };
      expect(detailDead.deliveryOutcome.outcome).toBe('failed');
      expect(detailDead.deliveries).toHaveLength(1);

      const unownedRetry = await app.request(
        `/api/audits/${processed.auditId}/deliveries/not-mine/retry`,
        { method: 'POST', headers: headers() },
      );
      expect(unownedRetry.status).toBe(404);

      const retryRes = await app.request(
        `/api/audits/${processed.auditId}/deliveries/deliv-1/retry`,
        { method: 'POST', headers: headers() },
      );
      expect(retryRes.status).toBe(200);
      expect(retriedIds).toEqual(['deliv-1']);

      // 3. Gateway delivered -> delivered
      gatewayJobStatus = 'delivered';
      const deliveredList = (await (
        await app.request('/api/audits?outcome=delivered', { headers: headers() })
      ).json()) as { items: Array<{ id: string; deliveryOutcome: { outcome: string } }> };
      expect(deliveredList.items).toHaveLength(1);
      expect(deliveredList.items[0]?.deliveryOutcome.outcome).toBe('delivered');
    } finally {
      runtime.close();
    }
  });
});
