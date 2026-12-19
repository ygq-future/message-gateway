import { describe, expect, it } from 'bun:test';
import { insertEventAudit } from '../audit/store';
import type { AuditStatus } from '../audit/types';
import { setAiMasterSwitch } from '../ai/providers';
import { adminCookieHeader, createTestAdminApp, createTestRuntime, seedSource } from '../testing';
import type { WebhookHubRuntime } from '../runtime';

const NOW_MS = 1_700_000_000_000;

function seedAudit(
  runtime: WebhookHubRuntime,
  id: string,
  status: AuditStatus,
  createdAt: number,
): void {
  const receivedAt = new Date(createdAt).toISOString();
  insertEventAudit(runtime.db, {
    id,
    eventId: `evt-${id}`,
    sourceKey: 'sms-inbox',
    sourceType: 'sms',
    origin: 'hook',
    status,
    aiStatus: 'ok',
    occurredAt: receivedAt,
    receivedAt,
    ingress: {
      origin: 'hook',
      sourceKey: 'sms-inbox',
      receivedAt,
      bodyBytes: 12,
      headers: {},
      rawPayload: 'disabled',
      rawPayloadTruncated: false,
    },
    normalized: {
      event: {
        eventId: `evt-${id}`,
        idempotencyKey: `idem-${id}`,
        sourceType: 'sms',
        sourceKey: 'sms-inbox',
        occurredAt: receivedAt,
        receivedAt,
        sender: {},
        title: '',
        content: 'body',
        tags: [],
        metadata: {},
      },
    },
    redaction: { totalHits: 0, byType: {}, byField: {}, hits: [] },
    ai: {
      status: 'ok',
      policy: 'inherit',
      aiEnabled: true,
      externalRequestMade: false,
      latencyMs: 0,
      fallbackApplied: false,
    },
    routing: { suppressed: false, matchedRules: [], routes: [] },
    rawPayloadEnc: null,
    rawPayloadExpiresAt: null,
    createdAt,
  });
}

describe('admin overview aggregation', () => {
  it('counts 24h audit outcomes, configuration inventory, and AI master state', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedSource(runtime, {
        key: 'sms-inbox',
        name: 'SMS Inbox',
        trustedInternal: true,
        adapter: { type: 'android_income_sms_gateway_webhook' },
      });
      seedAudit(runtime, 'audit-dispatched', 'dispatched', NOW_MS - 1000);
      seedAudit(runtime, 'audit-suppressed', 'suppressed', NOW_MS - 2000);
      seedAudit(runtime, 'audit-ai-filtered', 'ai_should_notify_false', NOW_MS - 2500);
      seedAudit(runtime, 'audit-failed', 'dispatch_failed', NOW_MS - 3000);
      // Outside the default 24h window.
      seedAudit(runtime, 'audit-stale', 'dispatched', NOW_MS - 48 * 60 * 60 * 1000);
      setAiMasterSwitch(runtime.db, true, NOW_MS);

      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/overview', {
        headers: { cookie: adminCookieHeader(NOW_MS) },
      });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as {
        ok: true;
        hours: number;
        audits: { ingress: number; filtered: number; degraded: number; dispatched: number };
        aiMasterEnabled: boolean;
        mailQueue: {
          queued: number;
          processing: number;
          failed: number;
          callbacksPending: number;
        };
        counts: { sources: number; sourcesEnabled: number; redactionRules: number };
        settings: { auditRetentionDays: number };
      };

      expect(payload.ok).toBe(true);
      expect(payload.hours).toBe(24);
      expect(payload.audits).toMatchObject({
        ingress: 4,
        filtered: 2,
        suppressed: 2,
        degraded: 1,
        dispatched: 1,
      });
      expect(payload.aiMasterEnabled).toBe(true);
      // The internal-mail queue is idle here; the shape must still be present for the dashboard.
      expect(payload.mailQueue).toEqual({
        queued: 0,
        processing: 0,
        failed: 0,
        callbacksPending: 0,
      });
      expect(payload.counts.sources).toBe(1);
      expect(payload.counts.sourcesEnabled).toBe(1);
      expect(payload.counts.redactionRules).toBeGreaterThan(0);
      expect(payload.settings).toEqual({ auditRetentionDays: 30 });
    } finally {
      runtime.close();
    }
  });

  it('rejects non-numeric or out-of-range windows', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/overview?hours=0', {
        headers: { cookie: adminCookieHeader(NOW_MS) },
      });
      expect(res.status).toBe(400);
    } finally {
      runtime.close();
    }
  });
});
