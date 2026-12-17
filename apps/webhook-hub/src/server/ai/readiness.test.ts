import { describe, expect, it } from 'bun:test';
import {
  beginAiProviderProbe,
  createAiProvider,
  deleteAiProvider,
  recordAiProviderProbeResult,
  setAiMasterSwitch,
  updateAiProvider,
} from './providers';
import { getAiReadiness } from './readiness';
import { createRoutingRule } from '../routing/store';
import { routingRuleInputSchema } from '../routing/types';
import {
  adminCookieHeader,
  createTestAdminApp,
  createTestRuntime,
  qualifyAiProvider,
  seedQualifiedAiProvider,
  seedSource,
} from '../testing';

const NOW_MS = 1_700_000_000_000;

function headers() {
  return { 'content-type': 'application/json', cookie: adminCookieHeader(NOW_MS) };
}

describe('AI readiness & probe lifecycle', () => {
  it('tracks untested, failed, stale on connection change, and preserved on rename/priority', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      expect(getAiReadiness(runtime.db)).toMatchObject({
        ready: false,
        canEnableMaster: false,
        reason: 'no_providers',
      });

      const provider = createAiProvider(
        runtime.db,
        {
          name: 'Primary',
          baseUrl: 'https://ai.test/v1',
          model: 'model-a',
          apiKey: 'secret-1',
          priority: 10,
          enabled: true,
        },
        runtime.secrets.encryptKey,
        NOW_MS,
      );
      expect(getAiReadiness(runtime.db).reason).toBe('untested_providers');

      // Stale probe sequence (out-of-order older probe) must NOT qualify or downgrade newer state.
      const firstProbe = beginAiProviderProbe(runtime.db, provider.id)!;
      const secondProbe = beginAiProviderProbe(runtime.db, provider.id)!;
      recordAiProviderProbeResult(runtime.db, provider.id, {
        probeSeq: secondProbe.probeSeq,
        configVersion: secondProbe.configVersion,
        status: 'ok',
        latencyMs: 12,
        testedAtMs: NOW_MS + 10,
      });
      // Out-of-order failure for probe 1 arrives later: must be ignored!
      recordAiProviderProbeResult(runtime.db, provider.id, {
        probeSeq: firstProbe.probeSeq,
        configVersion: firstProbe.configVersion,
        status: 'timeout',
        error: 'stale failure',
        latencyMs: 5000,
        testedAtMs: NOW_MS + 20,
      });
      expect(getAiReadiness(runtime.db)).toMatchObject({
        canEnableMaster: true,
        qualifiedProviderIds: [provider.id],
      });

      // Name & priority edits preserve qualification!
      const renamed = updateAiProvider(
        runtime.db,
        provider.id,
        { name: 'Renamed', priority: 20 },
        runtime.secrets.encryptKey,
        NOW_MS + 30,
      )!;
      expect(renamed.testState).toBe('passed');
      expect(renamed.qualified).toBe(true);

      // Connection-affecting edit (model) bumps configVersion -> stale!
      const updatedModel = updateAiProvider(
        runtime.db,
        provider.id,
        { model: 'model-b' },
        runtime.secrets.encryptKey,
        NOW_MS + 40,
      )!;
      expect(updatedModel.testState).toBe('stale');
      expect(updatedModel.qualified).toBe(false);
      expect(getAiReadiness(runtime.db)).toMatchObject({
        ready: false,
        canEnableMaster: false,
        reason: 'untested_providers',
        staleEnabledCount: 1,
      });
    } finally {
      runtime.close();
    }
  });

  it('recomputes qualified pool when disabling/deleting last provider and auto-disables master', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const p1 = seedQualifiedAiProvider(runtime, { name: 'P1', priority: 10 });
      const p2 = seedQualifiedAiProvider(runtime, { name: 'P2', priority: 20 });
      createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'AI summary rule',
          mode: 'ai_organize',
          targetChannelAlias: 'alerts',
        }),
        NOW_MS,
      );
      expect(getAiReadiness(runtime.db)).toMatchObject({
        ready: true,
        qualifiedProviderIds: [p1.id, p2.id],
        affectedRuleCount: 1,
      });

      updateAiProvider(
        runtime.db,
        p1.id,
        { enabled: false },
        runtime.secrets.encryptKey,
        NOW_MS + 1,
      );
      expect(getAiReadiness(runtime.db)).toMatchObject({
        ready: true,
        qualifiedProviderIds: [p2.id],
      });

      deleteAiProvider(runtime.db, p2.id);
      expect(getAiReadiness(runtime.db)).toMatchObject({
        ready: false,
        canEnableMaster: false,
        reason: 'no_enabled_providers',
        affectedRuleCount: 1,
      });
    } finally {
      runtime.close();
    }
  });

  it('returns 409 ai_not_ready on every AI-dependent admin API while allowing direct forwarding & ignoreWords', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedSource(runtime, {
        key: 'hook-1',
        name: 'Hook 1',
        sourceType: 'webhook',
        auth: { type: 'none' },
        trustedInternal: true,
        adapter: { type: 'generic_json', mapping: { contentPath: 'text' } },
      });
      const app = createTestAdminApp(runtime);

      // 1. Master switch ON blocked
      const masterRes = await app.request('/api/ai/settings', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ enabled: true }),
      });
      expect(masterRes.status).toBe(409);
      expect((await masterRes.json()) as { code: string }).toMatchObject({ code: 'ai_not_ready' });

      // 2. AI prompt policy blocked, ignoreWords allowed!
      const promptRes = await app.request('/api/ai/policy', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ extra: 'Custom instruction' }),
      });
      expect(promptRes.status).toBe(409);

      const ignoreRes = await app.request('/api/ai/policy', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ ignoreWords: 'newsletter\npromo' }),
      });
      expect(ignoreRes.status).toBe(200);

      // 3. Creating AI routing rule blocked, creating direct rule allowed!
      const aiRuleRes = await app.request('/api/routing/rules', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          mode: 'ai_organize',
          targetChannelAliases: ['tg-me'],
        }),
      });
      expect(aiRuleRes.status).toBe(409);

      const directRuleRes = await app.request('/api/routing/rules', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          mode: 'direct',
          targetChannelAliases: ['tg-me'],
        }),
      });
      expect(directRuleRes.status).toBe(201);

      // 4. Quick source notification AI mode blocked, direct allowed!
      const quickAiRes = await app.request('/api/sources/notifications/quick', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({
          sourceRef: 'webhook:hook-1',
          mode: 'ai_filter',
          targetChannelAliases: ['tg-me'],
        }),
      });
      expect(quickAiRes.status).toBe(409);

      // 5. Dry-run live mode blocked, skip mode allowed!
      const dryLiveRes = await app.request('/api/dry-run', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          sourceKey: 'hook-1',
          body: { text: 'hello' },
          aiMode: 'live',
        }),
      });
      expect(dryLiveRes.status).toBe(409);

      const drySkipRes = await app.request('/api/dry-run', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          sourceKey: 'hook-1',
          body: { text: 'hello' },
          aiMode: 'skip',
        }),
      });
      expect(drySkipRes.status).toBe(200);

      // Once a provider passes probe and master turns on, AI rule & policy succeed
      const p = createAiProvider(
        runtime.db,
        {
          name: 'Ready Node',
          baseUrl: 'https://ai.test/v1',
          model: 'm1',
          apiKey: 'secret',
          priority: 1,
          enabled: true,
        },
        runtime.secrets.encryptKey,
        NOW_MS,
      );
      qualifyAiProvider(runtime, p.id, NOW_MS + 1);
      setAiMasterSwitch(runtime.db, true, NOW_MS + 2);

      const okRuleRes = await app.request('/api/routing/rules', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          mode: 'ai_organize',
          targetChannelAliases: ['tg-me'],
        }),
      });
      expect(okRuleRes.status).toBe(201);
    } finally {
      runtime.close();
    }
  });
});
