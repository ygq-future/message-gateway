import { describe, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { defaultGuardSettings } from '@mg/shared/contracts';
import { createAiProvider, updateAiProvider } from '../../src/ai/providers';
import { aiProviders, redactionRules, routingRules, sources, systemSettings } from '../../src/db';
import {
  createCustomRedactionRule,
  ensureBuiltInRedactionRules,
  updateRedactionRule,
} from '../../src/redaction/rules';
import { createRoutingRule, reorderRoutingRules, updateRoutingRule } from '../../src/routing/store';
import {
  OUTBOUND_PROXY_SETTING_KEY,
  SYSTEM_ONE_SETTING_KEY,
  setDefaultProxyUrl,
  setSystemOneConfig,
  writeSetting,
} from '../../src/settings';
import { createSource, updateSource } from '../../src/sources/repository';
import {
  adminCookieHeader,
  createTestAdminApp,
  createTestRuntime,
  FakeGuardController,
} from '../testing';

const T1 = 1_700_000_000_000;
const T2 = 1_700_000_060_000;

function adminHeaders(): Record<string, string> {
  return {
    'content-type': 'application/json',
    cookie: adminCookieHeader(T1),
  };
}

describe('Phase 1 backend write idempotency', () => {
  it('skips DB writes in writeSetting and preserves ciphertext in setDefaultProxyUrl', () => {
    const runtime = createTestRuntime({ now: () => T1 });
    try {
      expect(writeSetting(runtime.db, 'test.flag', { a: 1 }, T1)).toBe(true);
      const firstRow = runtime.db.db
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.key, 'test.flag'))
        .get();
      expect(firstRow?.updatedAt).toBe(new Date(T1).toISOString());

      expect(writeSetting(runtime.db, 'test.flag', { a: 1 }, T2)).toBe(false);
      const secondRow = runtime.db.db
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.key, 'test.flag'))
        .get();
      expect(secondRow?.updatedAt).toBe(firstRow?.updatedAt);

      setDefaultProxyUrl(runtime.db, 'http://127.0.0.1:7890', T1, runtime.secrets.encryptKey);
      const firstProxy = runtime.db.db
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.key, OUTBOUND_PROXY_SETTING_KEY))
        .get();
      setDefaultProxyUrl(runtime.db, 'http://127.0.0.1:7890', T2, runtime.secrets.encryptKey);
      const secondProxy = runtime.db.db
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.key, OUTBOUND_PROXY_SETTING_KEY))
        .get();
      expect(secondProxy?.valueJson).toBe(firstProxy?.valueJson);
      expect(secondProxy?.updatedAt).toBe(firstProxy?.updatedAt);
    } finally {
      runtime.close();
    }
  });

  it('skips guard.configure() and DB write on unchanged PUT /api/guard', async () => {
    const guard = new FakeGuardController({ installed: true });
    const runtime = createTestRuntime({ now: () => T1, guard });
    try {
      const app = createTestAdminApp(runtime);
      const initial = { ...defaultGuardSettings, enabled: false, threshold: 0.55 };
      expect(
        (
          await app.request('/api/guard', {
            method: 'PUT',
            headers: adminHeaders(),
            body: JSON.stringify(initial),
          })
        ).status,
      ).toBe(200);
      const callsAfterFirst = guard.configured.length;

      const noopRes = await app.request('/api/guard', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify(initial),
      });
      expect(noopRes.status).toBe(200);
      expect(guard.configured.length).toBe(callsAfterFirst);
    } finally {
      runtime.close();
    }
  });

  it('preserves System One ciphertexts and updatedAt on unchanged save', () => {
    const runtime = createTestRuntime({ now: () => T1 });
    try {
      setSystemOneConfig(
        runtime.db,
        {
          baseUrl: 'https://api.example.com/v1',
          model: 'jev-1',
          apiKey: 'sk-sys-1',
          proxyMode: 'custom',
          proxyUrl: 'http://127.0.0.1:8888',
        },
        runtime.secrets.encryptKey,
        T1,
      );
      const firstRow = runtime.db.db
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.key, SYSTEM_ONE_SETTING_KEY))
        .get();

      setSystemOneConfig(
        runtime.db,
        {
          baseUrl: 'https://api.example.com/v1',
          model: 'jev-1',
          apiKey: 'sk-sys-1',
          proxyMode: 'custom',
          proxyUrl: 'http://127.0.0.1:8888',
        },
        runtime.secrets.encryptKey,
        T2,
      );
      const secondRow = runtime.db.db
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.key, SYSTEM_ONE_SETTING_KEY))
        .get();
      expect(secondRow?.valueJson).toBe(firstRow?.valueJson);
      expect(secondRow?.updatedAt).toBe(firstRow?.updatedAt);
    } finally {
      runtime.close();
    }
  });

  it('preserves AI provider ciphertext and updatedAt on no-op PATCH', () => {
    const runtime = createTestRuntime({ now: () => T1 });
    try {
      const created = createAiProvider(
        runtime.db,
        {
          name: 'Node A',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-node-a',
          model: 'gpt-4o-mini',
          priority: 1,
          enabled: true,
          proxyMode: 'custom',
          proxyUrl: 'http://127.0.0.1:7890',
        },
        runtime.secrets.encryptKey,
        T1,
      );
      const before = runtime.db.db
        .select()
        .from(aiProviders)
        .where(eq(aiProviders.id, created.id))
        .get();

      updateAiProvider(
        runtime.db,
        created.id,
        {
          name: 'Node A',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-node-a',
          model: 'gpt-4o-mini',
          priority: 1,
          enabled: true,
          proxyMode: 'custom',
          proxyUrl: 'http://127.0.0.1:7890',
        },
        runtime.secrets.encryptKey,
        T2,
      );
      const after = runtime.db.db
        .select()
        .from(aiProviders)
        .where(eq(aiProviders.id, created.id))
        .get();
      expect(after?.updatedAt).toBe(before?.updatedAt);
      expect(after?.apiKeyEnc).toBe(before?.apiKeyEnc);
      expect(after?.proxyUrl).toBe(before?.proxyUrl);
      expect(after?.configVersion).toBe(before?.configVersion);
    } finally {
      runtime.close();
    }
  });

  it('keeps routing rule version unchanged on no-op update and updates only changed priorities on reorder', () => {
    const runtime = createTestRuntime({ now: () => T1 });
    try {
      const ruleBase = {
        enabled: true,
        stopOnMatch: false,
        mode: 'direct' as const,
        aiPolicy: 'skip_fast_path' as const,
        aiFailureFallback: 'forward_original' as const,
        aiFailureFallbackExplicit: false,
        conditions: {},
        targetChannelAlias: 'tg',
        targetChannelAliases: ['tg'],
        contentPreset: 'smart' as const,
        pushLocale: 'zh-CN' as const,
        messageTemplate: '{{event.title}}',
      };
      const r1 = createRoutingRule(runtime.db, { ...ruleBase, name: 'Rule 1', priority: 0 }, T1);
      const r2 = createRoutingRule(runtime.db, { ...ruleBase, name: 'Rule 2', priority: 10 }, T1);
      const r3 = createRoutingRule(runtime.db, { ...ruleBase, name: 'Rule 3', priority: 20 }, T1);

      const unchanged = updateRoutingRule(runtime.db, r1.id, { name: 'Rule 1' }, T2);
      expect(unchanged?.version).toBe(r1.version);
      expect(unchanged?.updatedAt).toBe(r1.updatedAt);

      reorderRoutingRules(runtime.db, [r2.id, r1.id, r3.id], T2);
      const afterR1 = runtime.db.db
        .select()
        .from(routingRules)
        .where(eq(routingRules.id, r1.id))
        .get();
      const afterR2 = runtime.db.db
        .select()
        .from(routingRules)
        .where(eq(routingRules.id, r2.id))
        .get();
      const afterR3 = runtime.db.db
        .select()
        .from(routingRules)
        .where(eq(routingRules.id, r3.id))
        .get();
      expect(afterR1?.priority).toBe(10);
      expect(afterR2?.priority).toBe(0);
      expect(afterR3?.priority).toBe(20);
      expect(afterR3?.updatedAt).toBe(r3.updatedAt);
    } finally {
      runtime.close();
    }
  });

  it('preserves built-in and custom redaction rule updatedAt on no-op sync/update', () => {
    const runtime = createTestRuntime({ now: () => T1 });
    try {
      ensureBuiltInRedactionRules(runtime.db, T1);
      const before = runtime.db.db
        .select()
        .from(redactionRules)
        .where(eq(redactionRules.builtIn, true))
        .all();
      ensureBuiltInRedactionRules(runtime.db, T2);
      const after = runtime.db.db
        .select()
        .from(redactionRules)
        .where(eq(redactionRules.builtIn, true))
        .all();
      expect(after.every((row, idx) => row.updatedAt === before[idx]?.updatedAt)).toBe(true);

      const custom = createCustomRedactionRule(
        runtime.db,
        {
          name: 'Custom Token',
          description: '',
          placeholderType: 'SECRET',
          pattern: 'tok_[0-9]+',
          flags: 'g',
          validator: 'none',
          captureGroup: 0,
          enabled: true,
          sortOrder: 100,
        },
        T1,
      );
      const unchanged = updateRedactionRule(runtime.db, custom.id, { name: 'Custom Token' }, T2);
      expect(unchanged?.updatedAt).toBe(custom.updatedAt);
    } finally {
      runtime.close();
    }
  });

  it('preserves source secretEnc and updatedAt when unchanged secret is resubmitted', () => {
    const runtime = createTestRuntime({ now: () => T1 });
    try {
      const created = createSource(
        runtime.db,
        {
          key: 'hook-idem',
          name: 'Hook Idem',
          enabled: true,
          mode: 'pipeline',
          trustedInternal: false,
          auth: { type: 'bearer' },
          authSecret: 'super-secret-value',
          adapter: { type: 'generic_json', mapping: { contentPath: 'msg' } },
          rateLimit: { limit: 60, windowSeconds: 60 },
          dedupWindowSeconds: 300,
          reply: { status: 200, headers: {}, bodyType: 'json', body: { ok: true } },
        },
        runtime.secrets.encryptKey,
        T1,
      );
      const before = runtime.db.db.select().from(sources).where(eq(sources.id, created.id)).get();
      updateSource(
        runtime.db,
        created.id,
        { name: 'Hook Idem', authSecret: 'super-secret-value' },
        runtime.secrets.encryptKey,
        T2,
      );
      const after = runtime.db.db.select().from(sources).where(eq(sources.id, created.id)).get();
      expect(after?.secretEnc).toBe(before?.secretEnc);
      expect(after?.updatedAt).toBe(before?.updatedAt);
    } finally {
      runtime.close();
    }
  });
});
