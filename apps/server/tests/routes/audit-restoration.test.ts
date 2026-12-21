import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema } from '@mg/shared';
import type { FetchLike } from '../../src/ai/types';
import {
  pruneRedactionMappings,
  setRedactionMappingRetentionDays,
} from '../../src/audit/redaction-mappings';
import { findEventAudit } from '../../src/audit/store';
import { setInternalMailRetention } from '../../src/settings';
import type { ChatGatewayPort } from '../../src/runtime';
import { createRoutingRule } from '../../src/routing/store';
import { routingRuleInputSchema } from '../../src/routing/types';
import {
  adminCookieHeader,
  createFakeChatGatewayPort,
  createTestAdminApp,
  createTestRuntime,
  seedQualifiedAiProvider,
  seedSource,
} from '../testing';

const NOW_MS = 1_700_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const OTP = '482913';
const EMAIL = 'alice@example.com';

function headers(nowMs = NOW_MS): Record<string, string> {
  const cookie = adminCookieHeader(nowMs);
  return { 'content-type': 'application/json', cookie };
}

function dispatchGateway(): ChatGatewayPort {
  return createFakeChatGatewayPort({
    dispatch: (request) =>
      Promise.resolve({
        ok: true,
        dispatchId: request.dispatchId,
        channelAlias: request.channelAlias,
        acceptedCount: 1,
        deduplicatedCount: 0,
        deliveries: [],
      }),
    lookupDeliveries: () => Promise.resolve({ ok: true, deliveries: [] }),
  });
}

/** Echoes the OTP placeholder back in the AI summary so AI-output restoration is observable. */
const aiFetch: FetchLike = async (input, init) => {
  const url = input instanceof Request ? input.url : input.toString();
  if (!url.endsWith('/chat/completions')) return new Response('not found', { status: 404 });
  const rawBody =
    input instanceof Request
      ? await input.clone().text()
      : typeof init?.body === 'string'
        ? init.body
        : '';
  const token = rawBody.match(/\{\{OTP_[0-9a-f]+\}\}/)?.[0] ?? '';
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: {
            content: JSON.stringify({
              shouldNotify: true,
              urgency: 'high',
              category: 'security',
              title: '验证码',
              summary: token ? `Code ${token}` : 'Login alert',
              keyPoints: [],
              actions: [],
              reason: 'otp',
              tags: [],
            }),
          },
        },
      ],
      usage: { total_tokens: 9 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
};

function makeEvent() {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-restore-1',
    idempotencyKey: 'idem-restore-1',
    sourceType: 'sms',
    sourceKey: 'restore-src',
    occurredAt: '2026-12-11T01:00:00.000Z',
    receivedAt: '2026-12-11T01:00:01.000Z',
    sender: { name: 'Bank', address: EMAIL },
    title: `验证码 ${OTP}`,
    content: `您的验证码是 ${OTP}，5 分钟内有效。`,
    tags: [],
    metadata: {},
  });
}

function seedRestoreRuntime(now: () => number) {
  const runtime = createTestRuntime({
    now,
    fetchImpl: aiFetch,
    gateway: dispatchGateway(),
  });
  seedSource(runtime, {
    key: 'restore-src',
    name: 'Restore SMS',
    sourceType: 'sms',
    auth: { type: 'none' },
    trustedInternal: true,
    adapter: { type: 'generic_json', mapping: { contentPath: 'text' } },
  });
  createRoutingRule(
    runtime.db,
    routingRuleInputSchema.parse({
      name: 'Restore route',
      targetChannelAlias: 'alerts',
      mode: 'ai_filter',
      messageTemplate: '{{ai.summary}}',
      conditions: { sourceKeys: ['restore-src'] },
    }),
    NOW_MS,
  );
  seedQualifiedAiProvider(runtime, { timeoutMs: 2000 }, { enableMaster: true, nowMs: NOW_MS });
  return runtime;
}
function mappingCount(runtime: ReturnType<typeof createTestRuntime>) {
  return runtime.db.client
    .query<{ n: number }, []>('SELECT COUNT(*) AS n FROM redaction_mappings')
    .get()?.n;
}

describe('audit data and AI requests', () => {
  for (const retainRawPayload of [false, true]) {
    it(`keeps unrouted mail readable without AI processing (raw storage ${retainRawPayload})`, async () => {
      const runtime = createTestRuntime({ now: () => NOW_MS });
      try {
        setInternalMailRetention(runtime.db, { retainRawPayload, rawRetentionDays: 1 }, NOW_MS);
        const event = canonicalEventSchema.parse({
          ...makeEvent(),
          sourceKey: 'mail-collector',
          sourceType: 'email',
          metadata: {
            accountName: 'inbox@example.org',
            folder: 'INBOX',
            nested: { password: 'secret', address: EMAIL },
          },
        });
        const result = await runtime.processEvent(event, {
          sourceKey: event.sourceKey,
          origin: 'internal',
          headers: { cookie: 'session' },
          receivedAt: event.receivedAt,
          rawBody: Buffer.from(JSON.stringify(event)),
        });
        expect(result).toMatchObject({ status: 'unrouted', aiStatus: 'skipped' });
        const record = findEventAudit(runtime.db, result.auditId);
        expect(record?.redaction).toEqual({ hits: [], totalHits: 0, byType: {}, byField: {} });
        expect(record?.normalized.event).toMatchObject({
          content: event.content,
          title: event.title,
          sender: event.sender,
          metadata: { nested: { password: '[redacted]', address: EMAIL } },
        });
        expect(record?.ingress.headers.cookie).toBe('[redacted]');
        expect(mappingCount(runtime)).toBe(0);
        const app = createTestAdminApp(runtime);
        const list = await app.request('/api/audits?limit=5', { headers: headers() });
        expect(await list.json()).toMatchObject({
          items: [
            { subject: event.title, sourceMailbox: 'inbox@example.org', senderAddress: EMAIL },
          ],
        });
      } finally {
        runtime.close();
      }
    });
  }
  for (const retentionDays of [0, 1]) {
    it(`keeps restored AI output independent of mapping retention (${retentionDays} days)`, async () => {
      let now = NOW_MS;
      const runtime = seedRestoreRuntime(() => now);
      try {
        setRedactionMappingRetentionDays(runtime.db, retentionDays, now);
        const event = makeEvent();
        const result = await runtime.processEvent(event, {
          origin: 'hook',
          sourceKey: event.sourceKey,
          receivedAt: event.receivedAt,
          headers: { authorization: 'Bearer inbound-secret' },
        });
        expect(result.aiStatus).toBe('ok');
        const stored = findEventAudit(runtime.db, result.auditId);
        expect(stored?.normalized.event.content).toBe(event.content);
        expect(stored?.ai.output?.summary).toContain(OTP);
        expect(stored?.redaction.hits.some((hit) => hit.type === 'OTP')).toBe(true);
        expect((mappingCount(runtime) ?? 0) > 0).toBe(retentionDays > 0);
        now += 2 * DAY_MS;
        pruneRedactionMappings(runtime.db, now);
        expect(mappingCount(runtime)).toBe(0);
        const app = createTestAdminApp(runtime);
        const url = '/api/audits/' + result.auditId;
        expect((await app.request(url)).status).toBe(401);
        expect((await app.request('/api/audits')).status).toBe(401);
        const detail = await app.request(url, { headers: headers(now) });
        expect(await detail.json()).toMatchObject({
          audit: {
            ingress: { headers: { authorization: '[redacted]' } },
            normalized: { event: { content: event.content, sender: event.sender } },
            ai: { output: { summary: stored?.ai.output?.summary } },
          },
        });
      } finally {
        runtime.close();
      }
    });
  }
});
