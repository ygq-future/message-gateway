import { describe, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { AI_POLICY_DEFAULTS, AI_POLICY_MAX_CHARS } from '@mg/shared/contracts';
import {
  createTestAdminApp,
  createTestRuntime,
  adminCookieHeader,
  seedQualifiedAiProvider,
} from '../testing';
import { AI_POLICY_SETTING_KEY, getAiPolicy } from '../../src/ai/providers';
import { systemSettings } from '../../src/db';

const NOW_MS = 1_700_000_000_000;

interface PolicyEnvelope {
  ok: boolean;
  policy: Record<string, string>;
  defaults: Record<string, string>;
}

function adminHeaders(): Record<string, string> {
  return {
    'content-type': 'application/json',
    cookie: adminCookieHeader(NOW_MS),
  };
}

describe('AI policy admin API', () => {
  it('serves the built-in Chinese prompt sections until an operator saves overrides', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const initial = await app.request('/api/ai/policy', { headers: adminHeaders() });
      expect(initial.status).toBe(200);
      const body = (await initial.json()) as PolicyEnvelope;
      expect(body.policy).toEqual(AI_POLICY_DEFAULTS);
      expect(body.defaults).toEqual(AI_POLICY_DEFAULTS);
      expect(body.policy.extra).toBe('');
      expect(body.policy.classification).toContain('verification');
      expect(JSON.stringify(body)).not.toContain('apiKey');
    } finally {
      runtime.close();
    }
  });

  it('merges partial sections over the stored policy and persists only real overrides', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedQualifiedAiProvider(runtime, {}, { enableMaster: true, nowMs: NOW_MS });
      const app = createTestAdminApp(runtime);
      const first = await app.request('/api/ai/policy', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ summary: '两句话以内，先给结论。' }),
      });
      expect(first.status).toBe(200);
      const firstBody = (await first.json()) as PolicyEnvelope;
      expect(firstBody.policy.summary).toBe('两句话以内，先给结论。');
      expect(firstBody.policy.urgency).toBe(AI_POLICY_DEFAULTS.urgency);

      const row = runtime.db.db
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.key, AI_POLICY_SETTING_KEY))
        .get();
      const stored = JSON.parse(row?.valueJson ?? '{}') as Record<string, unknown>;
      expect(stored).toEqual({ summary: '两句话以内，先给结论。' });

      const second = await app.request('/api/ai/policy', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ extra: '  优先处理发票  ', ignoreWords: '  优惠券\n团购  ' }),
      });
      expect(second.status).toBe(200);
      const secondBody = (await second.json()) as PolicyEnvelope;
      expect(secondBody.policy.summary).toBe('两句话以内，先给结论。');
      expect(secondBody.policy.extra).toBe('优先处理发票');
      expect(getAiPolicy(runtime.db).extra).toBe('优先处理发票');
      expect(getAiPolicy(runtime.db).ignoreWords).toBe('优惠券\n团购');
      const clear = await app.request('/api/ai/policy', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ ignoreWords: '' }),
      });
      expect(clear.status).toBe(200);
      expect(getAiPolicy(runtime.db).ignoreWords).toBe('');
    } finally {
      runtime.close();
    }
  });

  it('drops stored overrides that match the defaults again so a reset follows future defaults', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedQualifiedAiProvider(runtime, {}, { enableMaster: true, nowMs: NOW_MS });
      const app = createTestAdminApp(runtime);
      await app.request('/api/ai/policy', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ urgency: '只看结果。', extra: 'ignore ads' }),
      });
      const reset = await app.request('/api/ai/policy', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify(AI_POLICY_DEFAULTS),
      });
      expect(reset.status).toBe(200);
      expect(((await reset.json()) as PolicyEnvelope).policy).toEqual(AI_POLICY_DEFAULTS);

      const row = runtime.db.db
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.key, AI_POLICY_SETTING_KEY))
        .get();
      expect(JSON.parse(row?.valueJson ?? 'null')).toEqual({});
    } finally {
      runtime.close();
    }
  });

  it('rejects empty, blank and oversized sections without touching the stored policy', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      for (const payload of [
        {},
        { urgency: '   ' },
        { summary: 'x'.repeat(AI_POLICY_MAX_CHARS + 1) },
        { extra: 42 },
      ]) {
        const response = await app.request('/api/ai/policy', {
          method: 'PUT',
          headers: adminHeaders(),
          body: JSON.stringify(payload),
        });
        expect(response.status).toBe(400);
        expect(((await response.json()) as { ok: boolean }).ok).toBe(false);
      }

      const malformed = await app.request('/api/ai/policy', {
        method: 'PUT',
        headers: adminHeaders(),
        body: '{not json',
      });
      expect(malformed.status).toBe(400);
      expect(getAiPolicy(runtime.db)).toEqual(AI_POLICY_DEFAULTS);
    } finally {
      runtime.close();
    }
  });

  it('falls back section by section when a stored row is hand-edited or blank', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      runtime.db.db
        .insert(systemSettings)
        .values({
          key: AI_POLICY_SETTING_KEY,
          valueJson: JSON.stringify({ urgency: '   ', summary: '自定义摘要', bogus: 'x' }),
          updatedAt: new Date(NOW_MS).toISOString(),
        })
        .run();

      const app = createTestAdminApp(runtime);
      const response = await app.request('/api/ai/policy', { headers: adminHeaders() });
      const body = (await response.json()) as PolicyEnvelope;
      expect(body.policy.urgency).toBe(AI_POLICY_DEFAULTS.urgency);
      expect(body.policy.summary).toBe('自定义摘要');
      expect(body.policy).not.toHaveProperty('bogus');
    } finally {
      runtime.close();
    }
  });
});
