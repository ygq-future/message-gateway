import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent, type MailDedupMatch } from '@mg/shared';
import type { FetchLike } from '../../src/ai/types';
import { sanitizeAuditPreviewText } from '../../src/audit/preview';
import { recordMailDuplicate } from '../../src/audit/store';
import type { AuditDedupMailbox, AuditDedupReference } from '../../src/audit/types';
import { eventAudits } from '../../src/db';
import type { ChatGatewayPort } from '../../src/runtime';
import { createRoutingRule } from '../../src/routing/store';
import { routingRuleInputSchema } from '../../src/routing/types';
import type { WebhookHubRuntime } from '../../src/runtime';
import {
  adminCookieHeader,
  createFakeChatGatewayPort,
  createFakeMailSourcePort,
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

const aiFetchImpl: FetchLike = (input) => {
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
  return Promise.resolve(new Response('not found', { status: 404 }));
};

function dispatchGateway(): ChatGatewayPort {
  return createFakeChatGatewayPort({
    dispatch: (request) => ({
      ok: true,
      dispatchId: request.dispatchId,
      channelAlias: request.channelAlias,
      acceptedCount: 1,
      deduplicatedCount: 0,
      deliveries: [],
    }),
    lookupDeliveries: () => ({ ok: true, deliveries: [] }),
  });
}

interface AuditListEnvelope {
  items: Array<{
    id: string;
    sourceKey: string;
    status: string;
    aiStatus: string;
    subject: string;
    senderName: string | null;
    senderAddress: string | null;
    recipientName: string | null;
    recipientAddress: string | null;
    sourceMailbox: string | null;
    sourceMailboxAddress: string | null;
    sourceFolder: string | null;
    sourceAccountId: string | null;
    dedupReference?: AuditDedupReference;
    dedupMailbox?: AuditDedupMailbox;
  }>;
  total: number;
  limit: number;
  offset: number;
}

interface AuditDetailEnvelope {
  audit: {
    id: string;
    status: string;
    subject: string;
    recipientName: string | null;
    recipientAddress: string | null;
    sourceMailbox: string | null;
    sourceMailboxAddress: string | null;
    sourceAccountId: string | null;
    dedupReference?: AuditDedupReference;
    dedupMailbox?: AuditDedupMailbox;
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

function insertHistoricalAudit(
  runtime: WebhookHubRuntime,
  input: {
    id: string;
    eventId: string;
    status: string;
    createdAt: number;
    title: string;
    sender: Record<string, unknown>;
    metadata: Record<string, unknown>;
    routing: Record<string, unknown>;
  },
): void {
  const occurredAt = '2026-12-11T01:00:00.000Z';
  const receivedAt = '2026-12-11T01:00:01.000Z';
  const aiStatus = input.status === 'deduplicated' ? 'skipped' : 'ok';
  runtime.db.db
    .insert(eventAudits)
    .values({
      id: input.id,
      eventId: input.eventId,
      sourceKey: 'mail-collector',
      sourceType: 'email',
      origin: 'internal',
      status: input.status,
      aiStatus,
      occurredAt,
      receivedAt,
      stageIngressJson: JSON.stringify({
        origin: 'internal',
        sourceKey: 'mail-collector',
        receivedAt,
        contentType: null,
        bodyBytes: 0,
        headers: {},
        rawPayload: 'omitted',
        rawPayloadTruncated: false,
      }),
      stageNormalizedJson: JSON.stringify({
        event: {
          eventId: input.eventId,
          idempotencyKey: `idem-${input.eventId}`,
          sourceType: 'email',
          sourceKey: 'mail-collector',
          occurredAt,
          receivedAt,
          sender: input.sender,
          title: input.title,
          content: '',
          tags: [],
          metadata: input.metadata,
        },
      }),
      stageRedactionJson: JSON.stringify({ totalHits: 0, byType: {}, byField: {}, hits: [] }),
      stageAiJson: JSON.stringify({
        status: aiStatus,
        policy: 'inherit',
        aiEnabled: false,
        externalRequestMade: false,
        latencyMs: 0,
        fallbackApplied: false,
      }),
      stageRoutingJson: JSON.stringify(input.routing),
      rawPayloadEnc: null,
      createdAt: input.createdAt,
    })
    .run();
}

describe('audit admin API', () => {
  it('filters, paginates and returns full 5-stage detail', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: aiFetchImpl,
      gateway: dispatchGateway(),
    });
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
      expect(suppressed.status).toBe('ai_should_notify_false');

      const app = createTestAdminApp(runtime);
      const bySource = await app.request('/api/audits?sourceKey=sms-fast', { headers: headers() });
      const sourceList = (await bySource.json()) as AuditListEnvelope;
      expect(sourceList.total).toBe(1);
      expect(sourceList.items[0]?.status).toBe('dispatched');

      const byStatus = await app.request('/api/audits?status=ai_should_notify_false', {
        headers: headers(),
      });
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
      expect(detail.audit.redaction.totalHits).toBe(0);
      expect(detail.audit.normalized.event.content).toContain('654321');
      expect(detail.audit.ingress.headers.authorization).toBe('[redacted]');
      expect(detail.audit.routing.routes[0]?.status).toBe('dispatched');
    } finally {
      runtime.close();
    }
  });

  it('records deduplicated mail audits with envelope fields but no body', async () => {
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
          accountName: 'Work Mail',
          accountAddress: 'me@example.com',
          folder: 'INBOX',
          recipientName: 'Ops',
          recipientAddress: 'alice@example.com',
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
      const dedupItem = list.items[0];
      expect(dedupItem).toMatchObject({
        subject: 'Sensitive subject',
        dedupMailbox: { accountId: 'acct-2', name: 'Work Mail', address: 'me@example.com' },
        senderName: 'Sender',
        senderAddress: 'sender@example.test',
        recipientName: 'Ops',
        recipientAddress: 'alice@example.com',
        sourceMailbox: 'Work Mail',
        sourceMailboxAddress: 'me@example.com',
        sourceFolder: 'INBOX',
      });
      expect(detail.audit.routing.routes).toEqual([]);
      expect(detail.audit.routing.dedup).toEqual(match);
      expect(detail.audit.normalized.event).toMatchObject({
        title: 'Sensitive subject',
        content: '',
        sender: { name: 'Sender', address: 'sender@example.test' },
        tags: [],
        metadata: {
          accountId: 'acct-2',
          accountName: 'Work Mail',
          accountAddress: 'me@example.com',
          folder: 'INBOX',
          recipientName: 'Ops',
          recipientAddress: 'alice@example.com',
        },
      });
      const serialized = JSON.stringify(detail.audit);
      expect(serialized).not.toContain('Sensitive body');
      expect(serialized).not.toContain('a'.repeat(64));
      expect(serialized).not.toContain('b'.repeat(64));
    } finally {
      runtime.close();
    }
  });

  it('shows historical dedup rows with first-email reference and collecting mailbox from accountId', async () => {
    let mailboxListCalls = 0;
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      mailSources: createFakeMailSourcePort({
        listMailboxes: () => {
          mailboxListCalls += 1;
          return {
            sourceKey: 'mail-collector',
            fetchedAt: NOW_MS,
            mailboxes: [
              {
                id: 'acct-first',
                name: 'First Mailbox',
                emailAddress: 'first@example.test',
                providerPreset: 'custom',
                enabled: true,
                folders: ['INBOX'],
                pollIntervalSeconds: 300,
                lastPolledAt: null,
                lastPollStatus: null,
                lastError: null,
                createdAt: '2026-12-11T00:00:00.000Z',
                updatedAt: '2026-12-11T00:00:00.000Z',
              },
              {
                id: 'acct-collect',
                name: 'Collecting Mailbox',
                emailAddress: 'collect@example.test',
                providerPreset: 'custom',
                enabled: true,
                folders: ['INBOX'],
                pollIntervalSeconds: 300,
                lastPolledAt: null,
                lastPollStatus: null,
                lastError: null,
                createdAt: '2026-12-11T00:00:00.000Z',
                updatedAt: '2026-12-11T00:00:00.000Z',
              },
            ],
          };
        },
      }),
    });
    try {
      insertHistoricalAudit(runtime, {
        id: 'audit-first',
        eventId: 'evt-first',
        status: 'unrouted',
        createdAt: NOW_MS,
        title: 'Original subject',
        sender: { name: 'Original Sender', address: '{{EMAIL_original}}' },
        metadata: {
          accountId: 'acct-first',
          accountName: 'First Mailbox',
          accountAddress: 'first@example.test',
          folder: 'INBOX',
          recipientName: 'Original Recipient',
          recipientAddress: '{{EMAIL_recipient}}',
        },
        routing: { suppressed: false, matchedRules: [], routes: [] },
      });
      const historicalMetadata = { accountId: 'acct-collect' };
      const dedup = {
        firstEventId: 'evt-first',
        firstAccountId: 'acct-first',
        accountId: 'acct-collect',
        mode: 'normalized',
        scope: 'all',
        windowMinutes: 30,
        stripForwardHeaders: true,
      };
      const routing = { suppressed: false, matchedRules: [], routes: [], dedup };
      insertHistoricalAudit(runtime, {
        id: 'audit-dup-1',
        eventId: 'evt-dup-1',
        status: 'deduplicated',
        createdAt: NOW_MS + 1000,
        title: '',
        sender: {},
        metadata: historicalMetadata,
        routing,
      });
      insertHistoricalAudit(runtime, {
        id: 'audit-dup-2',
        eventId: 'evt-dup-2',
        status: 'deduplicated',
        createdAt: NOW_MS + 2000,
        title: '',
        sender: {},
        metadata: historicalMetadata,
        routing,
      });
      insertHistoricalAudit(runtime, {
        id: 'audit-dup-missing',
        eventId: 'evt-dup-missing',
        status: 'deduplicated',
        createdAt: NOW_MS + 3000,
        title: '',
        sender: {},
        metadata: historicalMetadata,
        routing: { ...routing, dedup: { ...dedup, firstEventId: 'evt-pruned' } },
      });

      const app = createTestAdminApp(runtime);
      const listRes = await app.request('/api/audits?status=deduplicated', {
        headers: headers(),
      });
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as AuditListEnvelope;
      expect(list.total).toBe(3);
      expect(mailboxListCalls).toBe(1);
      const item = list.items.find((entry) => entry.id === 'audit-dup-1');
      expect(item).toMatchObject({
        status: 'deduplicated',
        subject: '',
        senderName: null,
        senderAddress: null,
        recipientName: null,
        recipientAddress: null,
        sourceAccountId: 'acct-collect',
        sourceMailbox: 'Collecting Mailbox',
        sourceMailboxAddress: 'collect@example.test',
        dedupReference: {
          eventId: 'evt-first',
          available: true,
          subject: 'Original subject',
          senderName: 'Original Sender',
          senderAddress: '{{EMAIL_original}}',
        },
        dedupMailbox: {
          accountId: 'acct-collect',
          name: 'Collecting Mailbox',
          address: 'collect@example.test',
        },
      });
      const serialized = JSON.stringify(item);
      expect(serialized).not.toContain('First Mailbox');
      expect(serialized).not.toContain('Original Recipient');
      expect(serialized).not.toContain('{{EMAIL_recipient}}');
      const missing = list.items.find((entry) => entry.id === 'audit-dup-missing');
      expect(missing).toMatchObject({
        dedupReference: {
          eventId: 'evt-pruned',
          available: false,
          subject: '',
          senderName: null,
          senderAddress: null,
        },
        dedupMailbox: {
          accountId: 'acct-collect',
          name: 'Collecting Mailbox',
          address: 'collect@example.test',
        },
      });

      const stored = runtime.db.db
        .select()
        .from(eventAudits)
        .all()
        .find((row) => row.id === 'audit-dup-1');
      expect(JSON.parse(stored?.stageNormalizedJson ?? '{}')).toMatchObject({
        event: { title: '', sender: {}, metadata: historicalMetadata },
      });

      const detailRes = await app.request('/api/audits/audit-dup-1', { headers: headers() });
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as AuditDetailEnvelope;
      expect(detail.audit).toMatchObject({
        id: 'audit-dup-1',
        status: 'deduplicated',
        subject: '',
        recipientName: null,
        recipientAddress: null,
        sourceAccountId: 'acct-collect',
        sourceMailbox: 'Collecting Mailbox',
        sourceMailboxAddress: 'collect@example.test',
        dedupReference: {
          eventId: 'evt-first',
          available: true,
          subject: 'Original subject',
          senderName: 'Original Sender',
          senderAddress: '{{EMAIL_original}}',
        },
        dedupMailbox: {
          accountId: 'acct-collect',
          name: 'Collecting Mailbox',
          address: 'collect@example.test',
        },
      });
      expect(detail.audit.normalized.event.metadata).toEqual(historicalMetadata);
      expect(mailboxListCalls).toBe(2);
    } finally {
      runtime.close();
    }
  });

  it('returns safe subject, sender and source metadata in the audit list', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: aiFetchImpl,
      gateway: dispatchGateway(),
    });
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
        metadata: {
          accountName: 'Work Mail',
          accountAddress: 'me@example.com',
          folder: 'INBOX',
          recipientName: 'Ops',
          recipientAddress: 'alice@example.com',
        },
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
      expect(item?.subject).toContain('654321');
      expect(item?.subject).not.toContain('\n');
      expect(item?.senderName).toBe('Bank Alert');
      expect(item?.senderAddress).toBe('alice@example.com');
      expect(item?.recipientName).toBe('Ops');
      expect(item?.recipientAddress).toBe('alice@example.com');
      expect(item?.sourceMailbox).toBe('Work Mail');
      expect(item?.sourceMailboxAddress).toBe('me@example.com');
      expect(item?.sourceFolder).toBe('INBOX');
      const serialized = JSON.stringify(list);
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
    const gateway = createFakeChatGatewayPort({
      dispatch: (request) => ({
        ok: true,
        dispatchId: request.dispatchId,
        channelAlias: request.channelAlias,
        acceptedCount: 1,
        deduplicatedCount: 0,
        deliveries: [],
      }),
      lookupDeliveries: ({ dispatchIds = [], eventIds = [] }) => {
        const ids = dispatchIds.length > 0 ? dispatchIds : eventIds;
        return {
          ok: true,
          deliveries: ids.map((dispatchId, idx) => ({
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
        };
      },
      retryDelivery: (deliveryId) => {
        if (deliveryId === 'deliv-1') {
          retriedIds.push(deliveryId);
          return {
            status: 200,
            data: { ok: true, delivery: { id: 'deliv-1', status: 'pending' } },
          };
        }
        return { status: 404, data: { ok: false, error: 'not found' } };
      },
    });

    const runtime = createTestRuntime({ now: () => NOW_MS, gateway });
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

  it('resolves webhook sourceName in audit list and detail endpoints', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const source = seedSource(runtime, {
        key: 'beszel-hook',
        name: 'Beszel Monitor',
        auth: { type: 'bearer' },
        authSecret: 'test-secret',
        adapter: { type: 'generic_text' },
      });
      const event = canonicalEventSchema.parse({
        schemaVersion: 1,
        eventId: 'evt-beszel',
        idempotencyKey: 'idem-beszel',
        sourceType: 'webhook',
        sourceKey: source.key,
        occurredAt: '2026-12-11T01:00:00.000Z',
        receivedAt: '2026-12-11T01:00:01.000Z',
        sender: {},
        title: 'Test Alert',
        content: 'CPU above 90%',
        tags: [],
        metadata: {},
      });
      await runtime.emitEvent(event, {
        origin: 'hook',
        sourceKey: source.key,
        sourceId: source.id,
        receivedAt: event.receivedAt,
        rawBody: Buffer.from(JSON.stringify({ title: 'Test Alert', message: 'CPU above 90%' })),
        contentType: 'application/json',
      });
      const app = createTestAdminApp(runtime);

      const listPayload = (await (
        await app.request('/api/audits', { headers: headers() })
      ).json()) as { items: Array<{ id: string; sourceKey: string; sourceName?: string | null }> };
      expect(listPayload.items[0]?.sourceKey).toBe('beszel-hook');
      expect(listPayload.items[0]?.sourceName).toBe('Beszel Monitor');

      const detailPayload = (await (
        await app.request(`/api/audits/${listPayload.items[0]!.id}`, { headers: headers() })
      ).json()) as { audit: { sourceKey: string; sourceName?: string | null } };
      expect(detailPayload.audit.sourceKey).toBe('beszel-hook');
      expect(detailPayload.audit.sourceName).toBe('Beszel Monitor');
    } finally {
      runtime.close();
    }
  });
});
