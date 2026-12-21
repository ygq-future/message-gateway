import { describe, expect, it } from 'bun:test';
import { findRedactionRuleByKey, listRedactionRules } from '../../src/redaction/rules';
import { adminCookieHeader, createTestAdminApp, createTestRuntime } from '../testing';

const NOW_MS = 1_700_000_000_000;

interface RuleEnvelope {
  rule: {
    id: string;
    key: string;
    builtIn: boolean;
    category: string;
    enabled: boolean;
    pattern: string;
  };
}

interface RuleListEnvelope {
  rules: RuleEnvelope['rule'][];
}

interface LiveTestEnvelope {
  text: string;
  spans: { type: string; placeholder: string }[];
  matchCount: number;
}

function adminHeaders(): Record<string, string> {
  return {
    'content-type': 'application/json',
    cookie: adminCookieHeader(NOW_MS),
  };
}

describe('redaction admin API', () => {
  it('lists seeded built-in rules with validators and patterns', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/redaction/rules', { headers: adminHeaders() });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as RuleListEnvelope;
      expect(payload.rules.length).toBeGreaterThanOrEqual(30);
      expect(payload.rules.every((rule) => rule.builtIn)).toBe(true);

      const idRule = payload.rules.find((rule) => rule.key === 'cn-id-card');
      expect(idRule?.category).toBe('cn_privacy');
      expect(idRule?.pattern.length).toBeGreaterThan(10);
    } finally {
      runtime.close();
    }
  });

  it('creates, toggles and deletes custom rules while protecting built-ins', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const createRes = await app.request('/api/redaction/rules', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          name: 'Order IDs',
          placeholderType: 'CUSTOM',
          pattern: 'ORD-\\d{8}',
          flags: 'g',
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as RuleEnvelope;
      expect(created.rule.builtIn).toBe(false);
      expect(created.rule.category).toBe('custom');

      const patchRes = await app.request(`/api/redaction/rules/${created.rule.id}`, {
        method: 'PATCH',
        headers: adminHeaders(),
        body: JSON.stringify({ enabled: false }),
      });
      expect(patchRes.status).toBe(200);
      expect(((await patchRes.json()) as RuleEnvelope).rule.enabled).toBe(false);

      const liveRes = await app.request('/api/redaction/test', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ text: 'order ORD-12345678', ruleIds: [created.rule.id] }),
      });
      expect(liveRes.status).toBe(200);
      const live = (await liveRes.json()) as LiveTestEnvelope;
      expect(live.text).toContain('{{CUSTOM_');
      expect(live.text).not.toContain('ORD-12345678');

      const builtIn = findRedactionRuleByKey(runtime.db, 'cn-id-card');
      if (!builtIn) throw new Error('Expected a seeded cn-id-card rule');

      const builtInPatternPatch = await app.request(`/api/redaction/rules/${builtIn.id}`, {
        method: 'PATCH',
        headers: adminHeaders(),
        body: JSON.stringify({ pattern: 'changed' }),
      });
      expect(builtInPatternPatch.status).toBe(400);

      const builtInToggle = await app.request(`/api/redaction/rules/${builtIn.id}`, {
        method: 'PATCH',
        headers: adminHeaders(),
        body: JSON.stringify({ enabled: false }),
      });
      expect(builtInToggle.status).toBe(200);
      expect(((await builtInToggle.json()) as RuleEnvelope).rule.enabled).toBe(false);

      const builtInDelete = await app.request(`/api/redaction/rules/${builtIn.id}`, {
        method: 'DELETE',
        headers: adminHeaders(),
      });
      expect(builtInDelete.status).toBe(400);

      const deleteRes = await app.request(`/api/redaction/rules/${created.rule.id}`, {
        method: 'DELETE',
        headers: adminHeaders(),
      });
      expect(deleteRes.status).toBe(200);
      expect(listRedactionRules(runtime.db).some((rule) => rule.id === created.rule.id)).toBe(
        false,
      );
    } finally {
      runtime.close();
    }
  });

  it('rejects unsafe patterns and returns only masked live-test output', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);

      const unsafe = await app.request('/api/redaction/rules', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          name: 'Unsafe',
          placeholderType: 'CUSTOM',
          pattern: '(a+)+$',
          flags: 'g',
        }),
      });
      expect(unsafe.status).toBe(400);

      const liveRes = await app.request('/api/redaction/test', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          text: '验证码 482913，身份证 11010519491231002X，手机 13800138000',
        }),
      });
      expect(liveRes.status).toBe(200);
      const live = (await liveRes.json()) as LiveTestEnvelope;
      expect(live.matchCount).toBeGreaterThanOrEqual(3);
      expect(live.text).toContain('{{OTP_');
      expect(live.text).toContain('{{ID_CARD_');
      expect(live.text).toContain('{{PHONE_');
      expect(JSON.stringify(live)).not.toContain('482913');
      expect(live.spans.every((span) => span.placeholder.length > 4)).toBe(true);

      const unknownRule = await app.request('/api/redaction/test', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ text: 'x', ruleIds: ['missing'] }),
      });
      expect(unknownRule.status).toBe(400);
    } finally {
      runtime.close();
    }
  });

  it('requires an admin session', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/redaction/rules');
      expect(res.status).toBe(401);
    } finally {
      runtime.close();
    }
  });
});
