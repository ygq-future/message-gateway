import { describe, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import {
  aiFailures,
  dedupKeys,
  eventAudits,
  sourceNotificationStates,
  sources,
} from '../../src/db';
import { insertEventAudit } from '../../src/audit/store';
import { createRoutingRule, listRoutingRules } from '../../src/routing/store';
import { routingRuleInputSchema } from '../../src/routing/types';
import { decryptSourceSecret, findSourceById } from '../../src/sources/repository';
import {
  adminCookieHeader,
  createTestAdminApp,
  createTestRuntime,
  TEST_ENCRYPT_KEY,
} from '../testing';

const NOW_MS = 1_700_000_000_000;

interface AdminSource {
  id: string;
  name: string;
  auth: { type: string };
  hasAuthSecret: boolean;
}

interface SourceEnvelope {
  source: AdminSource;
}

interface SourceListEnvelope {
  sources: AdminSource[];
}

interface SecretEnvelope {
  secret: string;
}

interface IssuesEnvelope {
  issues: { path: string }[];
}

function adminHeaders(): Record<string, string> {
  return {
    'content-type': 'application/json',
    cookie: adminCookieHeader(NOW_MS),
  };
}

describe('Sources admin API', () => {
  it('creates, lists, updates, rotates secrets and deletes sources without exposing secrets', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);

      const createRes = await app.request('/api/sources', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          key: 'android-sms',
          name: 'Android SMS',
          auth: { type: 'bearer' },
          authSecret: 'super-secret',
          adapter: { type: 'android_income_sms_gateway_webhook' },
        }),
      });
      expect(createRes.status).toBe(201);
      const createdPayload = (await createRes.json()) as SourceEnvelope;
      expect(createdPayload.source.auth).toEqual({ type: 'bearer' });
      expect(createdPayload.source.hasAuthSecret).toBe(true);
      expect(JSON.stringify(createdPayload)).not.toContain('super-secret');
      expect(JSON.stringify(createdPayload)).not.toContain('secretEnc');

      const sourceId = createdPayload.source.id;
      const row = runtime.db.db.select().from(sources).where(eq(sources.id, sourceId)).get();
      expect(row?.secretEnc).toBeTruthy();
      expect(row?.secretEnc).not.toBe('super-secret');

      const stored = findSourceById(runtime.db, sourceId);
      expect(stored).toBeDefined();
      expect(decryptSourceSecret(stored!, TEST_ENCRYPT_KEY)).toBe('super-secret');

      const listRes = await app.request('/api/sources', { headers: adminHeaders() });
      expect(listRes.status).toBe(200);
      const listPayload = (await listRes.json()) as SourceListEnvelope;
      expect(listPayload.sources).toHaveLength(1);
      expect(JSON.stringify(listPayload)).not.toContain('super-secret');

      const patchRes = await app.request(`/api/sources/${sourceId}`, {
        method: 'PATCH',
        headers: adminHeaders(),
        body: JSON.stringify({ name: 'Renamed SMS', authSecret: 'rotated-secret' }),
      });
      expect(patchRes.status).toBe(200);
      const patchedPayload = (await patchRes.json()) as SourceEnvelope;
      expect(patchedPayload.source.name).toBe('Renamed SMS');
      expect(JSON.stringify(patchedPayload)).not.toContain('rotated-secret');

      const rotated = findSourceById(runtime.db, sourceId);
      expect(decryptSourceSecret(rotated!, TEST_ENCRYPT_KEY)).toBe('rotated-secret');

      const deleteRes = await app.request(`/api/sources/${sourceId}`, {
        method: 'DELETE',
        headers: adminHeaders(),
      });
      expect(deleteRes.status).toBe(200);

      const missingRes = await app.request(`/api/sources/${sourceId}`, {
        method: 'DELETE',
        headers: adminHeaders(),
      });
      expect(missingRes.status).toBe(404);
    } finally {
      runtime.close();
    }
  });

  it('deleting a source keeps saved routing rules and unrelated sources intact', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const create = async (key: string) => {
        const res = await app.request('/api/sources', {
          method: 'POST',
          headers: adminHeaders(),
          body: JSON.stringify({
            key,
            name: key,
            auth: { type: 'none' },
            trustedInternal: true,
            adapter: { type: 'generic_text' },
          }),
        });
        expect(res.status).toBe(201);
        return ((await res.json()) as SourceEnvelope).source.id;
      };
      const sourceA = await create('hook-a');
      const sourceB = await create('hook-b');

      const ruleA = createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'Only A',
          mode: 'direct',
          targetChannelAliases: ['tg-me'],
          conditions: { sourceKeys: ['hook-a'] },
        }),
        NOW_MS,
      );
      const sharedRule = createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'Shared A and B',
          mode: 'direct',
          targetChannelAliases: ['tg-me'],
          conditions: { sourceKeys: ['hook-a', 'hook-b'] },
        }),
        NOW_MS + 1,
      );

      const deleteRes = await app.request(`/api/sources/${sourceA}`, {
        method: 'DELETE',
        headers: adminHeaders(),
      });
      expect(deleteRes.status).toBe(200);

      expect(listRoutingRules(runtime.db).map((rule) => rule.id)).toEqual([
        ruleA.id,
        sharedRule.id,
      ]);
      const remaining = (await (
        await app.request('/api/sources', { headers: adminHeaders() })
      ).json()) as SourceListEnvelope;
      expect(remaining.sources.map((source) => source.id)).toEqual([sourceB]);
    } finally {
      runtime.close();
    }
  });

  it('generates one-click random secrets', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/sources/generate-secret', {
        method: 'POST',
        headers: adminHeaders(),
      });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as SecretEnvelope;
      expect(payload.secret).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      runtime.close();
    }
  });

  it('rejects duplicate keys and unauthenticated sources that are not trusted internal', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const base = {
        key: 'duplicate',
        name: 'Duplicate',
        auth: { type: 'none' },
        trustedInternal: true,
        adapter: { type: 'generic_text' },
      };

      const first = await app.request('/api/sources', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify(base),
      });
      expect(first.status).toBe(201);

      const duplicate = await app.request('/api/sources', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify(base),
      });
      expect(duplicate.status).toBe(409);

      const untrusted = await app.request('/api/sources', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          key: 'untrusted',
          name: 'Untrusted',
          auth: { type: 'none' },
          trustedInternal: false,
          adapter: { type: 'generic_text' },
        }),
      });
      expect(untrusted.status).toBe(400);
      const payload = (await untrusted.json()) as IssuesEnvelope;
      expect(payload.issues.some((issue) => issue.path === 'trustedInternal')).toBe(true);
    } finally {
      runtime.close();
    }
  });

  it('renames source keys atomically across rules, pause states, dedup keys, audits and AI failures', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const createSourceReq = async (key: string, name: string) => {
        const res = await app.request('/api/sources', {
          method: 'POST',
          headers: adminHeaders(),
          body: JSON.stringify({
            key,
            name,
            auth: { type: 'bearer' },
            authSecret: 'secret-value',
            adapter: {
              type: 'generic_json',
              mapping: { titlePath: 'title', contentPath: 'message' },
            },
          }),
        });
        expect(res.status).toBe(201);
        return ((await res.json()) as SourceEnvelope).source.id;
      };

      const sourceId = await createSourceReq('test-f877df95', 'Beszel');
      await createSourceReq('taken-key', 'Other');

      createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'Beszel alerts',
          conditions: { sourceKeys: ['test-f877df95', 'other'] },
          targetChannelAlias: 'ops',
        }),
        NOW_MS,
      );
      runtime.db.db
        .insert(sourceNotificationStates)
        .values({
          sourceRef: 'webhook:test-f877df95',
          paused: true,
          pausedAt: new Date(NOW_MS).toISOString(),
          updatedAt: new Date(NOW_MS).toISOString(),
        })
        .run();
      runtime.db.db
        .insert(dedupKeys)
        .values({
          sourceKey: 'test-f877df95',
          dedupKey: 'fp:1',
          expiresAt: NOW_MS + 60_000,
          createdAt: NOW_MS,
        })
        .run();
      insertEventAudit(runtime.db, {
        id: 'audit-hook-1',
        eventId: 'evt-hook-1',
        sourceKey: 'test-f877df95',
        sourceType: 'webhook',
        origin: 'hook',
        status: 'dispatched',
        aiStatus: 'ok',
        occurredAt: new Date(NOW_MS).toISOString(),
        receivedAt: new Date(NOW_MS).toISOString(),
        ingress: {
          origin: 'hook',
          sourceKey: 'test-f877df95',
          sourceId,
          receivedAt: new Date(NOW_MS).toISOString(),
          bodyBytes: 10,
          headers: {},
          rawPayload: 'omitted',
          rawPayloadTruncated: false,
        },
        normalized: {
          event: {
            eventId: 'evt-hook-1',
            idempotencyKey: 'idem-1',
            sourceType: 'webhook',
            sourceKey: 'test-f877df95',
            occurredAt: new Date(NOW_MS).toISOString(),
            receivedAt: new Date(NOW_MS).toISOString(),
            sender: {},
            title: 'Test Alert',
            content: 'CPU high',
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
        createdAt: NOW_MS,
      });
      runtime.db.db
        .insert(aiFailures)
        .values({
          id: 'fail-1',
          providerId: 'p1',
          providerName: 'Node',
          model: 'm1',
          kind: 'analysis',
          status: 'timeout',
          eventId: 'evt-hook-1',
          sourceKey: 'test-f877df95',
          httpStatus: null,
          latencyMs: 100,
          error: 'timeout',
          promptEnc: 'enc',
          responseEnc: null,
          createdAt: NOW_MS,
          expiresAt: NOW_MS + 60_000,
        })
        .run();

      const conflict = await app.request(`/api/sources/${sourceId}`, {
        method: 'PATCH',
        headers: adminHeaders(),
        body: JSON.stringify({ key: 'taken-key' }),
      });
      expect(conflict.status).toBe(409);

      const renamed = await app.request(`/api/sources/${sourceId}`, {
        method: 'PATCH',
        headers: adminHeaders(),
        body: JSON.stringify({ key: 'beszel' }),
      });
      expect(renamed.status).toBe(200);
      expect(((await renamed.json()) as { source: { key: string } }).source.key).toBe('beszel');

      expect(listRoutingRules(runtime.db)[0]?.conditions.sourceKeys).toEqual(['beszel', 'other']);
      expect(
        runtime.db.db
          .select()
          .from(sourceNotificationStates)
          .where(eq(sourceNotificationStates.sourceRef, 'webhook:beszel'))
          .get()?.paused,
      ).toBe(true);
      expect(
        runtime.db.db.select().from(dedupKeys).where(eq(dedupKeys.sourceKey, 'beszel')).all(),
      ).toHaveLength(1);
      expect(
        runtime.db.db.select().from(eventAudits).where(eq(eventAudits.id, 'audit-hook-1')).get()
          ?.sourceKey,
      ).toBe('beszel');
      expect(
        runtime.db.db.select().from(aiFailures).where(eq(aiFailures.id, 'fail-1')).get()?.sourceKey,
      ).toBe('beszel');
    } finally {
      runtime.close();
    }
  });
});
