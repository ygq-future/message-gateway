import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema } from '@mg/shared';
import { sourceNotificationStates } from '../../src/db/schema';
import type { WebhookHubRuntime } from '../../src/runtime';
import { createRoutingRule, listRoutingRules } from '../../src/routing/store';
import { routingRuleInputSchema } from '../../src/routing/types';
import {
  isSourceNotificationPaused,
  makeSourceRef,
  sourceRefFromEvent,
} from '../../src/routing/source-binding';
import { createTestRuntime, seedSource, adminCookieHeader, createTestAdminApp } from '../testing';

const NOW_MS = 1_700_000_000_000;

function pauseSource(runtime: WebhookHubRuntime, sourceRef: string, nowMs = NOW_MS): void {
  const nowIso = new Date(nowMs).toISOString();
  runtime.db.db
    .insert(sourceNotificationStates)
    .values({ sourceRef, paused: true, pausedAt: nowIso, updatedAt: nowIso })
    .run();
}

describe('source notification pause binding', () => {
  it('resumes a previously paused source without adding pause records or modifying another source', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      pauseSource(runtime, 'mailbox:first');
      pauseSource(runtime, 'webhook:second');
      const app = createTestAdminApp(runtime);
      const cookie = adminCookieHeader(NOW_MS);
      const headers = { 'content-type': 'application/json', cookie };
      const resume = (sourceRef: string) =>
        app.request('/api/sources/notifications/resume', {
          method: 'PUT',
          headers,
          body: JSON.stringify({ sourceRef }),
        });
      expect((await resume('wrong')).status).toBe(400);
      expect((await resume('mailbox:first')).status).toBe(200);
      expect(isSourceNotificationPaused(runtime.db, 'mailbox:first')).toBe(false);
      const result = await app.request('/api/sources/notifications/paused', { headers });
      expect(await result.json()).toMatchObject({ paused: [{ sourceRef: 'webhook:second' }] });
      expect((await resume('mailbox:absent')).status).toBe(200);
      expect(runtime.db.db.select().from(sourceNotificationStates).all()).toHaveLength(2);
    } finally {
      runtime.close();
    }
  });
  it('derives source refs from trusted origin and mailbox metadata', () => {
    const event = canonicalEventSchema.parse({
      schemaVersion: 1,
      eventId: 'evt-1',
      idempotencyKey: 'idem-1',
      sourceType: 'email',
      sourceKey: 'mail-collector',
      occurredAt: new Date(NOW_MS).toISOString(),
      receivedAt: new Date(NOW_MS).toISOString(),
      sender: {},
      title: 'Mail',
      content: 'body',
      metadata: { accountId: ' personal ' },
    });

    expect(sourceRefFromEvent(event, 'internal')).toBe('mailbox:personal');
    expect(sourceRefFromEvent(event, 'hook')).toBe('webhook:mail-collector');
    expect(sourceRefFromEvent({ ...event, metadata: {} }, 'internal')).toBe(
      'webhook:mail-collector',
    );
    expect(sourceRefFromEvent({ ...event, metadata: { accountId: '  ' } }, 'internal')).toBe(
      'webhook:mail-collector',
    );
    expect(makeSourceRef('webhook', 'hook-a')).toBe('webhook:hook-a');
  });

  it('suppresses only the paused source while shared rules and other sources keep working', async () => {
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

      pauseSource(runtime, 'webhook:hook-a');
      expect(isSourceNotificationPaused(runtime.db, 'webhook:hook-a')).toBe(true);
      expect(isSourceNotificationPaused(runtime.db, 'webhook:hook-b')).toBe(false);
      expect(isSourceNotificationPaused(runtime.db, 'mailbox:personal')).toBe(false);

      const makeEvent = (sourceKey: string, eventId: string) =>
        canonicalEventSchema.parse({
          schemaVersion: 1,
          eventId,
          idempotencyKey: `idem-${eventId}`,
          sourceType: 'webhook',
          sourceKey,
          occurredAt: new Date(NOW_MS).toISOString(),
          receivedAt: new Date(NOW_MS).toISOString(),
          sender: {},
          title: `Alert ${sourceKey}`,
          content: `body ${sourceKey}`,
        });

      const suppressed = await runtime.processEvent(makeEvent('hook-a', 'evt-a'), {
        origin: 'hook',
        sourceKey: 'hook-a',
        receivedAt: new Date(NOW_MS).toISOString(),
      });
      expect(suppressed.status).toBe('suppressed');

      const other = await runtime.processEvent(makeEvent('hook-b', 'evt-b'), {
        origin: 'hook',
        sourceKey: 'hook-b',
        receivedAt: new Date(NOW_MS).toISOString(),
      });
      expect(other.status).not.toBe('suppressed');
      expect(other.matchedRuleCount).toBe(1);

      // Pausing one source never mutates or removes existing saved routing rules.
      expect(listRoutingRules(runtime.db)).toMatchObject([
        {
          id: shared.id,
          enabled: true,
          conditions: { sourceKeys: ['hook-a', 'hook-b'] },
          targetChannelAliases: ['tg-me'],
        },
      ]);
    } finally {
      runtime.close();
    }
  });
});
