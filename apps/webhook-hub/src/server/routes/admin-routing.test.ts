import { describe, expect, it } from 'bun:test';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import {
  adminCookieHeader,
  createFakeChatGatewayPort,
  createTestAdminApp,
  createTestRuntime,
  seedQualifiedAiProvider,
} from '../testing';

const NOW_MS = 1_700_000_000_000;

function headers(): Record<string, string> {
  return {
    'content-type': 'application/json',
    cookie: adminCookieHeader(NOW_MS),
  };
}

const channel: ChannelAliasSummary = {
  alias: 'alerts',
  displayName: 'Alerts',
  enabled: true,
  bindingCount: 1,
  providers: ['telegram'],
  targets: [
    {
      targetType: 'chat',
      targetId: '-100200',
      label: '运维群',
      providerType: 'telegram',
      accountName: 'Ops TG Bot',
    },
  ],
};

interface RuleEnvelope {
  rule: {
    id: string;
    name: string;
    priority: number;
    mode: string;
    aiPolicy: string;
    contentPreset: string;
    pushLocale: string;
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
    let gatewayCalls = 0;
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      gateway: createFakeChatGatewayPort({
        listChannels: () => {
          gatewayCalls += 1;
          return Promise.resolve({ channels: [], fetchedAt: null, stale: false });
        },
        dispatch: () => {
          gatewayCalls += 1;
          return Promise.reject(new Error('unexpected gateway call'));
        },
      }),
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
        body: JSON.stringify({ name: 'Renamed' }),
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
      expect(gatewayCalls).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('delegates channel sync to the injected gateway and honours refresh', async () => {
    let channelCalls = 0;
    let healthy = true;
    const forceCalls: Array<boolean | undefined> = [];
    const gateway = createFakeChatGatewayPort({
      listChannels: (options) => {
        channelCalls += 1;
        forceCalls.push(options?.force);
        if (!healthy) {
          return Promise.resolve({
            channels: [channel],
            fetchedAt: NOW_MS,
            stale: true,
            error: 'Gateway returned HTTP 503',
          });
        }
        return Promise.resolve({ channels: [channel], fetchedAt: NOW_MS, stale: false });
      },
    });
    const runtime = createTestRuntime({ now: () => NOW_MS, gateway });
    try {
      const app = createTestAdminApp(runtime);
      const first = (await (
        await app.request('/api/gateway/channels', { headers: headers() })
      ).json()) as ChannelsEnvelope;
      expect(first.channels).toHaveLength(1);
      expect(first.stale).toBe(false);
      expect(first.channels[0]?.targets).toEqual([
        {
          targetType: 'chat',
          targetId: '-100200',
          label: '运维群',
          providerType: 'telegram',
          accountName: 'Ops TG Bot',
        },
      ]);

      healthy = false;
      const degraded = (await (
        await app.request('/api/gateway/channels', { headers: headers() })
      ).json()) as ChannelsEnvelope & { error?: string };
      expect(channelCalls).toBe(2);
      expect(degraded.stale).toBe(true);
      expect(degraded.channels).toHaveLength(1);
      expect(degraded.error).toContain('503');

      const forced = (await (
        await app.request('/api/gateway/channels?refresh=1', { headers: headers() })
      ).json()) as ChannelsEnvelope;
      expect(channelCalls).toBe(3);
      expect(forced.stale).toBe(true);
      expect(forced.channels).toHaveLength(1);
      expect(forceCalls).toEqual([false, false, true]);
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
      ).json()) as { auditRetentionDays: number };
      expect(initial.auditRetentionDays).toBe(30);

      const updated = await app.request('/api/settings', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ auditRetentionDays: 7 }),
      });
      expect(updated.status).toBe(200);
      const body = (await updated.json()) as {
        auditRetentionDays: number;
      };
      expect(body.auditRetentionDays).toBe(7);
      expect(body).not.toHaveProperty('gatewayBaseUrl');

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

  it('upgrades only rules still on the default template', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedQualifiedAiProvider(runtime, {}, { enableMaster: true, nowMs: NOW_MS });
      const app = createTestAdminApp(runtime);
      const create = (body: Record<string, unknown>) =>
        app.request('/api/routing/rules', {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify(body),
        });

      const legacy = (await (
        await create({
          name: 'Legacy default',
          targetChannelAlias: 'alerts',
          messageTemplate: '{{event.title}}\n\n{{event.content}}',
        })
      ).json()) as RuleEnvelope;
      expect(legacy.rule.contentPreset).toBe('custom');
      const custom = (await (
        await create({
          name: 'Custom',
          targetChannelAlias: 'digest',
          messageTemplate: '{{ai.summary}}',
        })
      ).json()) as RuleEnvelope;
      const alreadySmart = (await (
        await create({ name: 'Smart', targetChannelAlias: 'news', mode: 'ai_organize' })
      ).json()) as RuleEnvelope;
      expect(alreadySmart.rule.contentPreset).toBe('smart');
      expect(alreadySmart.rule.mode).toBe('ai_organize');

      const upgrade = await app.request('/api/routing/rules/upgrade-defaults', {
        method: 'POST',
        headers: headers(),
      });
      expect(upgrade.status).toBe(200);
      const upgraded = (await upgrade.json()) as {
        upgraded: number;
        rules: RuleEnvelope['rule'][];
      };
      expect(upgraded.upgraded).toBe(1);
      const byId = new Map(upgraded.rules.map((rule) => [rule.id, rule]));
      expect(byId.get(legacy.rule.id)?.contentPreset).toBe('smart');
      expect(byId.get(custom.rule.id)?.contentPreset).toBe('custom');
      expect(byId.get(alreadySmart.rule.id)?.contentPreset).toBe('smart');

      const again = (await (
        await app.request('/api/routing/rules/upgrade-defaults', {
          method: 'POST',
          headers: headers(),
        })
      ).json()) as { upgraded: number };
      expect(again.upgraded).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('persists the push locale and rejects unsupported values', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const initial = (await (
        await app.request('/api/routing/push-locale', { headers: headers() })
      ).json()) as { pushLocale: string };
      expect(initial.pushLocale).toBe('zh-CN');

      const updated = await app.request('/api/routing/push-locale', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ pushLocale: 'en-US' }),
      });
      expect(updated.status).toBe(200);
      expect(((await updated.json()) as { pushLocale: string }).pushLocale).toBe('en-US');
      expect(
        (
          (await (
            await app.request('/api/routing/push-locale', { headers: headers() })
          ).json()) as { pushLocale: string }
        ).pushLocale,
      ).toBe('en-US');

      const invalid = await app.request('/api/routing/push-locale', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ pushLocale: 'fr-FR' }),
      });
      expect(invalid.status).toBe(400);
    } finally {
      runtime.close();
    }
  });

  it('defaults per-rule push locale to inherit and persists overrides', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const createdRes = await app.request('/api/routing/rules', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ name: 'Default locale', targetChannelAlias: 'alerts' }),
      });
      const created = (await createdRes.json()) as RuleEnvelope;
      expect(created.rule.pushLocale).toBe('inherit');

      const overriddenRes = await app.request('/api/routing/rules', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          name: 'English alerts',
          targetChannelAlias: 'alerts',
          pushLocale: 'en-US',
        }),
      });
      expect(overriddenRes.status).toBe(201);
      const overridden = (await overriddenRes.json()) as RuleEnvelope;
      expect(overridden.rule.pushLocale).toBe('en-US');

      const patchedRes = await app.request(`/api/routing/rules/${overridden.rule.id}`, {
        method: 'PATCH',
        headers: headers(),
        body: JSON.stringify({ pushLocale: 'zh-CN' }),
      });
      expect(patchedRes.status).toBe(200);
      expect(((await patchedRes.json()) as RuleEnvelope).rule.pushLocale).toBe('zh-CN');

      const listed = (await (
        await app.request('/api/routing/rules', { headers: headers() })
      ).json()) as RuleListEnvelope;
      expect(listed.rules.find((rule) => rule.id === overridden.rule.id)?.pushLocale).toBe('zh-CN');

      const invalid = await app.request('/api/routing/rules', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          name: 'Invalid locale',
          targetChannelAlias: 'alerts',
          pushLocale: 'fr-FR',
        }),
      });
      expect(invalid.status).toBe(400);
    } finally {
      runtime.close();
    }
  });

  it('keeps mode and the stored template when only the preset is patched', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedQualifiedAiProvider(runtime, {}, { enableMaster: true, nowMs: NOW_MS });
      const app = createTestAdminApp(runtime);
      const created = (await (
        await app.request('/api/routing/rules', {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({
            name: 'Custom first',
            targetChannelAlias: 'alerts',
            mode: 'ai_filter',
            contentPreset: 'custom',
            messageTemplate: '{{event.title}}: {{ai.summary}}',
          }),
        })
      ).json()) as RuleEnvelope & { rule: { messageTemplate: string } };
      expect(created.rule.mode).toBe('ai_filter');

      const patched = (await (
        await app.request(`/api/routing/rules/${created.rule.id}`, {
          method: 'PATCH',
          headers: headers(),
          body: JSON.stringify({ contentPreset: 'smart' }),
        })
      ).json()) as RuleEnvelope & { rule: { messageTemplate: string } };

      expect(patched.rule.contentPreset).toBe('smart');
      expect(patched.rule.mode).toBe('ai_filter');
      expect(patched.rule.messageTemplate).toBe('{{event.title}}: {{ai.summary}}');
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
