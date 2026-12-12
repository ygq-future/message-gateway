import { describe, expect, it } from 'bun:test';
import type { FetchLike } from '../ai/types';
import { adminCookieHeader, createTestAdminApp, createTestRuntime } from '../testing';

const NOW_MS = 1_700_000_000_000;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function headers(): Record<string, string> {
  return {
    'content-type': 'application/json',
    cookie: adminCookieHeader(NOW_MS),
  };
}

const channel = {
  alias: 'alerts',
  displayName: 'Alerts',
  enabled: true,
  bindingCount: 1,
  providers: ['telegram'],
};

interface RuleEnvelope {
  rule: {
    id: string;
    name: string;
    priority: number;
    aiPolicy: string;
    conditions: Record<string, unknown>;
    targetChannelAlias: string;
  };
}

interface RuleListEnvelope {
  rules: RuleEnvelope['rule'][];
}

interface ChannelsEnvelope {
  channels: (typeof channel)[];
  stale: boolean;
}

describe('routing admin API', () => {
  it('creates, updates, reorders and deletes routing rules', async () => {
    let fetchCalls = 0;
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => {
        fetchCalls += 1;
        return Promise.resolve(new Response('not found', { status: 404 }));
      },
    });
    try {
      const app = createTestAdminApp(runtime);

      const empty = await app.request('/api/routing/rules', { headers: headers() });
      expect(((await empty.json()) as RuleListEnvelope).rules).toHaveLength(0);

      const firstRes = await app.request('/api/routing/rules', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          name: 'Primary alert',
          targetChannelAlias: 'alerts',
          messageTemplate: '{{event.title}}',
          conditions: { sourceKeys: ['android-sms'] },
        }),
      });
      expect(firstRes.status).toBe(201);
      const first = (await firstRes.json()) as RuleEnvelope;
      expect(first.rule.priority).toBe(100);

      const secondRes = await app.request('/api/routing/rules', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          name: 'Secondary alert',
          targetChannelAlias: 'digest',
          messageTemplate: '{{event.content}}',
          priority: 200,
        }),
      });
      expect(secondRes.status).toBe(201);
      const second = (await secondRes.json()) as RuleEnvelope;

      const patchRes = await app.request(`/api/routing/rules/${first.rule.id}`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({ name: 'Renamed', maskPushContent: true }),
      });
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as RuleEnvelope;
      expect(patched.rule.name).toBe('Renamed');

      const orderRes = await app.request('/api/routing/rules/order', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ ids: [second.rule.id, first.rule.id] }),
      });
      expect(orderRes.status).toBe(200);
      const ordered = (await orderRes.json()) as RuleListEnvelope;
      expect(ordered.rules.map((rule) => rule.id)).toEqual([second.rule.id, first.rule.id]);
      expect(ordered.rules.map((rule) => rule.priority)).toEqual([0, 10]);

      const deleteRes = await app.request(`/api/routing/rules/${first.rule.id}`, {
        method: 'DELETE',
        headers: headers(),
      });
      expect(deleteRes.status).toBe(200);
      const remaining = (await app.request('/api/routing/rules', { headers: headers() })).json();
      expect(((await remaining) as RuleListEnvelope).rules).toHaveLength(1);

      const invalidRes = await app.request('/api/routing/rules', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          name: 'Unsafe',
          targetChannelAlias: 'alerts',
          messageTemplate: 'x',
          conditions: { content: { mode: 'regex', value: '(a+)+$' } },
        }),
      });
      expect(invalidRes.status).toBe(400);
      expect(fetchCalls).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('caches channel sync and degrades to the cached snapshot when the gateway is down', async () => {
    let channelCalls = 0;
    let healthy = true;
    const fetchImpl: FetchLike = (input) => {
      if (
        input instanceof Request ? input.url : input.toString().endsWith('/internal/v1/channels')
      ) {
        channelCalls += 1;
        if (!healthy) return Promise.resolve(new Response('down', { status: 503 }));
        return Promise.resolve(jsonResponse({ ok: true, channels: [channel] }));
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    };
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      const app = createTestAdminApp(runtime);
      const first = (await (
        await app.request('/api/gateway/channels', { headers: headers() })
      ).json()) as ChannelsEnvelope;
      expect(first.channels).toHaveLength(1);
      expect(first.stale).toBe(false);

      healthy = false;
      const cached = (await (
        await app.request('/api/gateway/channels', { headers: headers() })
      ).json()) as ChannelsEnvelope;
      expect(channelCalls).toBe(1);
      expect(cached.stale).toBe(false);
      expect(cached.channels).toHaveLength(1);

      const forced = (await (
        await app.request('/api/gateway/channels?refresh=1', { headers: headers() })
      ).json()) as ChannelsEnvelope;
      expect(channelCalls).toBe(2);
      expect(forced.stale).toBe(true);
      expect(forced.channels).toHaveLength(1);
    } finally {
      runtime.close();
    }
  });

  it('persists settings and validates the retention window', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const initial = (await (
        await app.request('/api/settings', { headers: headers() })
      ).json()) as { auditRetentionDays: number; gatewayBaseUrl: string };
      expect(initial.auditRetentionDays).toBe(30);

      const updated = await app.request('/api/settings', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({
          gatewayBaseUrl: 'http://127.0.0.1:3200/',
          auditRetentionDays: 7,
        }),
      });
      expect(updated.status).toBe(200);
      const body = (await updated.json()) as {
        gatewayBaseUrl: string;
        auditRetentionDays: number;
      };
      expect(body.gatewayBaseUrl).toBe('http://127.0.0.1:3200');
      expect(body.auditRetentionDays).toBe(7);

      const invalid = await app.request('/api/settings', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ auditRetentionDays: 8 }),
      });
      expect(invalid.status).toBe(400);
    } finally {
      runtime.close();
    }
  });

  it('requires a session for admin routes', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/routing/rules');
      expect(res.status).toBe(401);
    } finally {
      runtime.close();
    }
  });
});
