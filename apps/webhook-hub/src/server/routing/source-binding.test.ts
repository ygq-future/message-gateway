import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema } from '@mg/shared';
import { createRoutingRule } from './store';
import { routingRuleInputSchema } from './types';
import {
  isSourceNotificationPaused,
  setSourceNotificationPaused,
  summarizeSourceNotifications,
  upsertSimpleSourceNotification,
} from './source-binding';
import { adminCookieHeader, createTestAdminApp, createTestRuntime, seedSource } from '../testing';

const NOW_MS = 1_700_000_000_000;

function headers() {
  return { 'content-type': 'application/json', cookie: adminCookieHeader(NOW_MS) };
}

describe('source notifications binding & pause isolation', () => {
  it('resumes a paused source only when the requested rule version is saved', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const sourceRef = 'webhook:github';
      const save = (resume: boolean, expectedVersion?: number) =>
        app.request('/api/sources/notifications/quick', {
          method: 'PUT',
          headers: headers(),
          body: JSON.stringify({
            sourceRef,
            mode: 'direct',
            targetChannelAliases: ['personal'],
            resume,
            expectedVersion,
          }),
        });
      setSourceNotificationPaused(runtime.db, sourceRef, true, NOW_MS);
      expect((await save(false)).status).toBe(200);
      expect(isSourceNotificationPaused(runtime.db, sourceRef)).toBe(true);
      expect((await save(true, 99)).status).toBe(409);
      expect(isSourceNotificationPaused(runtime.db, sourceRef)).toBe(true);
      expect((await save(true, 1)).status).toBe(200);
      expect(isSourceNotificationPaused(runtime.db, sourceRef)).toBe(false);
    } finally {
      runtime.close();
    }
  });

  it('upserts simple webhook rules idempotently and detects optimistic version conflicts', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const readiness = {
        ready: false,
        canEnableMaster: false,
        masterEnabled: false,
        reason: 'no_providers' as const,
        totalProviderCount: 0,
        enabledProviderCount: 0,
        qualifiedProviderCount: 0,
        qualifiedProviderIds: [],
        untestedEnabledCount: 0,
        staleEnabledCount: 0,
        failedEnabledCount: 0,
        affectedRuleCount: 0,
        affectedRules: [],
      };

      const first = upsertSimpleSourceNotification(
        runtime.db,
        {
          sourceRef: 'webhook:github',
          sourceLabel: 'GitHub',
          mode: 'direct',
          targetChannelAliases: ['tg-me'],
        },
        readiness,
        NOW_MS,
      );
      expect(first.ok).toBe(true);
      if (!first.ok) throw new Error('expected ok');
      expect(first.rule.name).toBe('GitHub · 全部发送原文');
      const foreign = upsertSimpleSourceNotification(
        runtime.db,
        {
          sourceRef: 'webhook:other',
          ruleId: first.rule.id,
          mode: 'direct',
          targetChannelAliases: ['other'],
        },
        readiness,
        NOW_MS,
      );
      expect(foreign).toMatchObject({ ok: false, status: 409, code: 'rule_scope_mismatch' });
      const mail = summarizeSourceNotifications(
        'mailbox:personal',
        [{ ...first.rule, conditions: { sourceKeys: ['mail-collector'] } }],
        undefined,
        { mailboxIds: ['personal'], webhooks: [] },
      );
      expect(mail.kind).toBe('complex');
      expect(first.rule.version).toBe(1);
      expect(first.rule.targetChannelAliases).toEqual(['tg-me']);
      expect(first.rule.aiFailureFallback).toBe('forward_original');

      // An explicitly saved pause survives quick-setup edits of the same simple rule.
      const pausedRule = createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'Paused quick rule',
          mode: 'direct',
          targetChannelAliases: ['tg-me'],
          conditions: { sourceKeys: ['paused-source'] },
          aiFailureFallback: 'pause',
        }),
        NOW_MS,
      );
      const pausedUpdate = upsertSimpleSourceNotification(
        runtime.db,
        {
          sourceRef: 'webhook:paused-source',
          ruleId: pausedRule.id,
          mode: 'direct',
          targetChannelAliases: ['tg-me'],
        },
        readiness,
        NOW_MS,
      );
      expect(pausedUpdate.ok).toBe(true);
      if (!pausedUpdate.ok) throw new Error('expected ok');
      expect(pausedUpdate.rule.aiFailureFallback).toBe('pause');

      const longSource = upsertSimpleSourceNotification(
        runtime.db,
        {
          sourceRef: 'webhook:long',
          sourceLabel: '长'.repeat(120),
          mode: 'direct',
          targetChannelAliases: ['tg-me'],
        },
        readiness,
        NOW_MS,
      );
      if (!longSource.ok) throw new Error(longSource.error);
      expect(longSource.rule.name).toHaveLength(120);
      expect(longSource.rule.name.endsWith('… · 全部发送原文')).toBe(true);

      // Retry without version updates the SAME simple rule rather than duplicating it.
      const second = upsertSimpleSourceNotification(
        runtime.db,
        {
          sourceRef: 'webhook:github',
          sourceLabel: 'GitHub',
          mode: 'direct',
          targetChannelAliases: ['tg-me', 'qq-group'],
        },
        readiness,
        NOW_MS + 1000,
      );
      expect(second.ok).toBe(true);
      if (!second.ok) throw new Error('expected ok');
      expect(second.rule.id).toBe(first.rule.id);
      expect(second.rule.version).toBe(2);
      expect(second.rule.targetChannelAliases).toEqual(['tg-me', 'qq-group']);

      // Stale version fails cleanly with 409 version_conflict + currentRule.
      const conflict = upsertSimpleSourceNotification(
        runtime.db,
        {
          sourceRef: 'webhook:github',
          mode: 'direct',
          targetChannelAliases: ['tg-me'],
          ruleId: first.rule.id,
          expectedVersion: 1,
        },
        readiness,
        NOW_MS + 2000,
      );
      expect(conflict).toMatchObject({
        ok: false,
        status: 409,
        code: 'version_conflict',
      });
    } finally {
      runtime.close();
    }
  });

  it('pauses only the targeted source while preserving shared rules for other sources', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedSource(runtime, {
        key: 'hook-a',
        name: 'Hook A',
        sourceType: 'webhook',
        auth: { type: 'none' },
        trustedInternal: true,
        adapter: { type: 'generic_json', mapping: { contentPath: 'text' } },
      });
      seedSource(runtime, {
        key: 'hook-b',
        name: 'Hook B',
        sourceType: 'webhook',
        auth: { type: 'none' },
        trustedInternal: true,
        adapter: { type: 'generic_json', mapping: { contentPath: 'text' } },
      });

      const shared = createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'Shared Webhook Forward',
          mode: 'direct',
          targetChannelAliases: ['tg-me'],
          conditions: { sourceKeys: ['hook-a', 'hook-b'] },
        }),
        NOW_MS,
      );

      setSourceNotificationPaused(runtime.db, 'webhook:hook-a', true, NOW_MS + 10);
      expect(isSourceNotificationPaused(runtime.db, 'webhook:hook-a')).toBe(true);
      expect(isSourceNotificationPaused(runtime.db, 'webhook:hook-b')).toBe(false);

      const app = createTestAdminApp(runtime);
      const editShared = await app.request('/api/sources/notifications/quick', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({
          sourceRef: 'webhook:hook-a',
          ruleId: shared.id,
          mode: 'direct',
          targetChannelAliases: ['other'],
          resume: true,
        }),
      });
      expect(editShared.status).toBe(409);
      expect(isSourceNotificationPaused(runtime.db, 'webhook:hook-a')).toBe(true);
      const summaryRes = await app.request('/api/sources/notifications', { headers: headers() });
      expect(summaryRes.status).toBe(200);
      const summaryBody = (await summaryRes.json()) as {
        notifications: Record<string, ReturnType<typeof summarizeSourceNotifications>>;
      };
      expect(summaryBody.notifications['webhook:hook-a']).toMatchObject({
        paused: true,
        kind: 'complex',
      });
      expect(summaryBody.notifications['webhook:hook-a']?.rules[0]).toMatchObject({
        id: shared.id,
        shared: true,
        impactedSourceCount: 2,
      });

      // Event from hook-a is suppressed without mutating shared rule; hook-b still dispatches!
      const suppressed = await runtime.processEvent(
        canonicalEventSchema.parse({
          schemaVersion: 1,
          eventId: 'evt-a',
          idempotencyKey: 'idem-a',
          sourceType: 'webhook',
          sourceKey: 'hook-a',
          occurredAt: new Date(NOW_MS).toISOString(),
          receivedAt: new Date(NOW_MS).toISOString(),
          sender: {},
          title: 'Alert A',
          content: 'body a',
        }),
        { origin: 'hook', sourceKey: 'hook-a', receivedAt: new Date(NOW_MS).toISOString() },
      );
      expect(suppressed.status).toBe('suppressed');

      const pauseApi = await app.request('/api/sources/notifications/pause', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ sourceRef: 'webhook:hook-a', paused: false }),
      });
      expect(pauseApi.status).toBe(200);
      expect(isSourceNotificationPaused(runtime.db, 'webhook:hook-a')).toBe(false);
    } finally {
      runtime.close();
    }
  });
});
