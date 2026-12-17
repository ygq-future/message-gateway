import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema } from '@mg/shared';
import type { FetchLike } from '../ai/types';
import {
  pruneRedactionMappings,
  setRedactionMappingRetentionDays,
} from '../audit/redaction-mappings';
import { findEventAudit } from '../audit/store';
import type { AuditRestorationSummary } from '../audit/types';
import type { ChatGatewayPort } from '../gateway/client';
import { createRoutingRule } from '../routing/store';
import { routingRuleInputSchema } from '../routing/types';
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

interface AuditListResponse {
  items: Array<{
    id: string;
    subject: string;
    senderAddress: string | null;
    restoration?: AuditRestorationSummary;
  }>;
}

interface AuditDetailResponse {
  audit: {
    normalized: {
      event: {
        title: string;
        content: string;
        sender: { address?: string };
      };
    };
    ingress: { headers: Record<string, string> };
    ai: { output?: { summary: string } };
    restoration?: AuditRestorationSummary;
  };
}

describe('authenticated audit placeholder restoration', () => {
  it('restores list and detail placeholders from mappings while keeping stored data redacted', async () => {
    const runtime = seedRestoreRuntime(() => NOW_MS);
    try {
      const event = makeEvent();
      const processed = await runtime.processEvent(event, {
        origin: 'hook',
        sourceKey: 'restore-src',
        receivedAt: event.receivedAt,
        headers: { authorization: 'Bearer inbound-secret' },
      });
      expect(processed.aiStatus).toBe('ok');

      const storedBefore = findEventAudit(runtime.db, processed.auditId);
      expect(storedBefore?.normalized.event.content).not.toContain(OTP);
      expect(storedBefore?.normalized.event.content).toContain('{{OTP_');
      expect(storedBefore?.normalized.event.sender.address).not.toContain(EMAIL);
      expect(storedBefore?.ai.output?.summary).toContain('{{OTP_');
      expect(storedBefore?.ai.output?.summary).not.toContain(OTP);

      const app = createTestAdminApp(runtime);

      // Unauthenticated access remains blocked; restoration only happens on the authenticated API.
      expect((await app.request('/api/audits')).status).toBe(401);
      expect((await app.request(`/api/audits/${processed.auditId}`)).status).toBe(401);

      const listRes = await app.request('/api/audits?sourceKey=restore-src', {
        headers: headers(),
      });
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as AuditListResponse;
      expect(list.items).toHaveLength(1);
      expect(list.items[0]?.subject).toContain(OTP);
      expect(list.items[0]?.senderAddress).toBe(EMAIL);
      expect(list.items[0]?.restoration?.status).toBe('complete');
      expect(list.items[0]?.restoration?.restored).toBeGreaterThanOrEqual(2);
      expect(list.items[0]?.restoration?.expired).toBe(0);

      const detailRes = await app.request(`/api/audits/${processed.auditId}`, {
        headers: headers(),
      });
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as AuditDetailResponse;
      expect(detail.audit.normalized.event.title).toContain(OTP);
      expect(detail.audit.normalized.event.content).toContain(OTP);
      expect(detail.audit.normalized.event.sender.address).toBe(EMAIL);
      expect(detail.audit.ai.output?.summary).toContain(OTP);
      expect(detail.audit.ingress.headers.authorization).toBe('[redacted]');
      expect(detail.audit.restoration?.status).toBe('complete');

      // Responses are projections only: the persisted stages and AI output stay placeholder-safe.
      const storedAfter = findEventAudit(runtime.db, processed.auditId);
      expect(storedAfter?.normalized.event.content).not.toContain(OTP);
      expect(storedAfter?.normalized.event.title).not.toContain(OTP);
      expect(storedAfter?.normalized.event.sender.address).not.toContain(EMAIL);
      expect(storedAfter?.ai.output?.summary).not.toContain(OTP);
    } finally {
      runtime.close();
    }
  });

  it('leaves placeholders redacted and reports expired mappings once retention closes', async () => {
    let nowMs = NOW_MS;
    const runtime = seedRestoreRuntime(() => nowMs);
    try {
      const event = makeEvent();
      const processed = await runtime.processEvent(event, {
        origin: 'hook',
        sourceKey: 'restore-src',
        receivedAt: event.receivedAt,
        headers: {},
      });
      expect(processed.aiStatus).toBe('ok');
      const app = createTestAdminApp(runtime);

      nowMs = NOW_MS + 8 * DAY_MS;
      const expiredDetail = (await (
        await app.request(`/api/audits/${processed.auditId}`, { headers: headers(nowMs) })
      ).json()) as AuditDetailResponse;
      expect(expiredDetail.audit.normalized.event.content).not.toContain(OTP);
      expect(expiredDetail.audit.normalized.event.content).toContain('{{OTP_');
      expect(expiredDetail.audit.normalized.event.sender.address).not.toContain(EMAIL);
      expect(expiredDetail.audit.ai.output?.summary).not.toContain(OTP);
      expect(expiredDetail.audit.restoration?.status).toBe('expired');
      expect(expiredDetail.audit.restoration?.expired).toBeGreaterThan(0);
      expect(expiredDetail.audit.restoration?.restored).toBe(0);

      const expiredList = (await (
        await app.request('/api/audits?sourceKey=restore-src', { headers: headers(nowMs) })
      ).json()) as AuditListResponse;
      expect(expiredList.items[0]?.subject).not.toContain(OTP);
      expect(expiredList.items[0]?.senderAddress).not.toContain(EMAIL);
      expect(expiredList.items[0]?.restoration?.status).toBe('expired');

      // Once the retention worker removes the expired rows, the same view reports them unavailable.
      expect(pruneRedactionMappings(runtime.db, nowMs)).toBeGreaterThan(0);
      const prunedDetail = (await (
        await app.request(`/api/audits/${processed.auditId}`, { headers: headers(nowMs) })
      ).json()) as AuditDetailResponse;
      expect(prunedDetail.audit.normalized.event.content).not.toContain(OTP);
      expect(prunedDetail.audit.restoration?.status).toBe('unavailable');
      expect(prunedDetail.audit.restoration?.unavailable).toBeGreaterThan(0);
    } finally {
      runtime.close();
    }
  });

  it('keeps placeholders when mapping retention is off and never decrypts anything', async () => {
    const runtime = seedRestoreRuntime(() => NOW_MS);
    try {
      setRedactionMappingRetentionDays(runtime.db, 0, NOW_MS);
      const event = makeEvent();
      const processed = await runtime.processEvent(event, {
        origin: 'hook',
        sourceKey: 'restore-src',
        receivedAt: event.receivedAt,
        headers: {},
      });
      expect(processed.aiStatus).toBe('ok');

      const app = createTestAdminApp(runtime);
      const detailRes = await app.request(`/api/audits/${processed.auditId}`, {
        headers: headers(),
      });
      const detail = (await detailRes.json()) as AuditDetailResponse;
      expect(detail.audit.normalized.event.content).not.toContain(OTP);
      expect(detail.audit.normalized.event.content).toContain('{{OTP_');
      expect(detail.audit.restoration?.status).toBe('unavailable');
      expect(detail.audit.restoration?.restored).toBe(0);
      expect(JSON.stringify(detail)).not.toContain(OTP);
      expect(JSON.stringify(detail)).not.toContain(EMAIL);
    } finally {
      runtime.close();
    }
  });
});
