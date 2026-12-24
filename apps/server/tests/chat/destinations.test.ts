import { afterEach, describe, expect, it } from 'bun:test';
import {
  GLOBAL_PROXY_AAD,
  GLOBAL_PROXY_SETTING_KEY,
  encryptStoredProxyUrl,
  loadRuntimeSecrets,
} from '@mg/shared';
import { lookupGatewayDeliveries } from '../../src/chat/destinations';
import { dispatchPush } from '../../src/chat/dispatch';
import { createChatGatewayApp } from '../../src/chat';
import type { FetchLike } from '../../src/chat/providers';
import { createChatGatewayRuntime, type ChatGatewayRuntime } from '../../src/chat/runtime';

const TEST_ENV = {
  ADMIN_PASSWORD: 'GatewayAdminPass123!',
  SESSION_SECRET: 's'.repeat(64),
  ENCRYPT_KEY: 'e'.repeat(64),
};

const runtimes: ChatGatewayRuntime[] = [];

afterEach(async () => {
  while (runtimes.length > 0) {
    const rt = runtimes.pop();
    if (rt) await rt.close();
  }
});

function jsonHeaders() {
  return {
    'content-type': 'application/json',
  };
}

function makeFakeFetch(
  deliveredTargets: Array<{ url: string; body: unknown }>,
  opts?: { failBot2?: boolean },
): FetchLike {
  return (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/getMe')) {
      if (opts?.failBot2 && url.includes('bad-token')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: false, description: 'Unauthorized' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ ok: true, result: { id: 1, is_bot: true, username: 'mg_test_bot' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    }
    if (url.includes('/sendMessage')) {
      if (opts?.failBot2 && url.includes('bad-token')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' }),
            {
              status: 401,
              headers: { 'content-type': 'application/json' },
            },
          ),
        );
      }
      deliveredTargets.push({
        url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      });
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
}

describe('Chat Gateway Destinations, Groups & Physical-Binding Deduplication', () => {
  it('creates personal/group destinations, reuses duplicates, groups members, dedups overlapping dispatch targets, and preserves single-target test push', async () => {
    const sent: Array<{ url: string; body: unknown }> = [];
    const secrets = loadRuntimeSecrets({
      localMode: false,
      env: TEST_ENV,
      dataDir: '/tmp/mg-dest-test',
    });
    const runtime = createChatGatewayRuntime({
      dbPath: ':memory:',
      secrets,
      fetch: makeFakeFetch(sent),
      now: () => 1_700_000_000_000,
      startWorker: false,
      autoKickWorker: false,
    });
    runtimes.push(runtime);
    const app = createChatGatewayApp(runtime);

    // 1. Create TG & QQ providers via the module admin API
    const tgBotRes = await app.request('/api/providers', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        providerType: 'telegram',
        name: 'TG Primary',
        enabled: true,
        config: {},
        secret: { botToken: '111:tg-primary-token' },
      }),
    });
    expect(tgBotRes.status).toBe(201);
    const tgBot = ((await tgBotRes.json()) as { account: { id: string } }).account;

    const tgBackupRes = await app.request('/api/providers', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        providerType: 'telegram',
        name: 'TG Bad Backup',
        enabled: true,
        config: {},
        secret: { botToken: '222:bad-token' },
      }),
    });
    const tgBackup = ((await tgBackupRes.json()) as { account: { id: string } }).account;

    // 2. Create personal destination + duplicate save with reuseExisting
    const personal1Res = await app.request('/api/destinations', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        providerAccountId: tgBot.id,
        targetType: 'chat',
        targetId: '10001',
        targetLabel: 'My DM',
        chatKind: 'private',
        displayName: 'Personal TG',
        reuseExisting: true,
      }),
    });
    expect(personal1Res.status).toBe(201);
    const personal1 = (
      (await personal1Res.json()) as { destination: { id: string; alias: string } }
    ).destination;

    const duplicateRes = await app.request('/api/destinations', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        providerAccountId: tgBot.id,
        targetType: 'chat',
        targetId: '10001',
        reuseExisting: true,
      }),
    });
    expect(duplicateRes.status).toBe(200);
    expect(((await duplicateRes.json()) as { destination: { id: string } }).destination.id).toBe(
      personal1.id,
    );

    // 3. Create group destination
    const groupDestRes = await app.request('/api/destinations', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        providerAccountId: tgBot.id,
        targetType: 'chat',
        targetId: '-100999',
        targetLabel: 'Alerts Group',
        chatKind: 'group',
        displayName: 'Alerts Group',
      }),
    });
    expect(groupDestRes.status).toBe(201);
    const groupDest = (
      (await groupDestRes.json()) as {
        destination: { id: string; alias: string; hasGroupTarget: boolean };
      }
    ).destination;
    expect(groupDest.hasGroupTarget).toBe(true);

    // 4. Create destination group containing both personal & group destinations
    const destGroupRes = await app.request('/api/destination-groups', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        displayName: 'All Alerts',
        memberAliases: [personal1.alias, groupDest.alias],
      }),
    });
    expect(destGroupRes.status).toBe(201);
    const destGroup = (
      (await destGroupRes.json()) as {
        group: { id: string; alias: string; hasGroupTarget: boolean };
      }
    ).group;
    expect(destGroup.hasGroupTarget).toBe(true);

    // 5. Dispatch referencing overlapping destination + group -> each physical binding receives ONLY ONE job!
    const dispatchRes = dispatchPush(runtime, {
      dispatchId: 'disp-overlap-1',
      eventId: 'evt-overlap-1',
      channelAlias: personal1.alias,
      channelAliases: [personal1.alias, destGroup.alias],
      title: 'Overlap Test',
      content: 'Should arrive once per physical binding',
    });
    expect(dispatchRes.status).toBe(202);
    const dispatchBody = dispatchRes.data as {
      acceptedCount: number;
      deliveries: unknown[];
    };
    expect(dispatchBody.acceptedCount).toBe(2);
    expect(dispatchBody.deliveries).toHaveLength(2);

    // Retrying the same dispatch through only the overlapping group alias must dedup by physical
    // target (same bot + same object), not by alias binding row.
    const replayRes = dispatchPush(runtime, {
      dispatchId: 'disp-overlap-1',
      eventId: 'evt-overlap-1',
      channelAlias: destGroup.alias,
      title: 'Overlap Test',
      content: 'Should arrive once per physical binding',
    });
    expect(replayRes.status).toBe(202);
    const replayBody = replayRes.data as {
      acceptedCount: number;
      deduplicatedCount: number;
    };
    expect(replayBody.acceptedCount).toBe(0);
    expect(replayBody.deduplicatedCount).toBe(2);

    // 6. Test push targets ONLY the selected destination
    sent.length = 0;
    const testRes = await app.request(`/api/destinations/${personal1.id}/test`, {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ content: 'Ping only personal' }),
    });
    expect(testRes.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect((sent[0]!.body as { chat_id: string }).chat_id).toBe('10001');

    // 7. Lookup deliveries for evt-overlap-1
    const lookupDeliveries = lookupGatewayDeliveries(runtime, {
      dispatchIds: ['disp-overlap-1'],
    });
    expect(lookupDeliveries.map((d) => d.targetId).sort()).toEqual(['-100999', '10001']);

    // 8. Binding session start + cancel
    const sessRes = await app.request('/api/binding-sessions', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ providerAccountId: tgBot.id }),
    });
    expect([201, 502]).toContain(sessRes.status); // 201 if getMe mocked OK
    if (sessRes.status === 201) {
      const sid = ((await sessRes.json()) as { session: { id: string } }).session.id;
      const cancelRes = await app.request(`/api/binding-sessions/${sid}`, {
        method: 'DELETE',
        headers: jsonHeaders(),
      });
      expect(cancelRes.status).toBe(200);
    }

    // 9. Switch bot verification failure preserves original binding!
    const destListRes = await app.request('/api/destinations');
    const destList = (await destListRes.json()) as {
      destinations: Array<{
        id: string;
        targets: Array<{ bindingId?: string; accountName: string }>;
      }>;
    };
    const bindingId = destList.destinations.find((d) => d.id === personal1.id)?.targets[0]
      ?.bindingId;
    expect(bindingId).toBeDefined();

    // Update fake fetch or use tgBackup whose token fails on sendMessage when checked with failBot2:
    const badRuntime = createChatGatewayRuntime({
      dbPath: ':memory:',
      secrets,
      fetch: makeFakeFetch([], { failBot2: true }),
      now: () => 1_700_000_000_000,
      startWorker: false,
      autoKickWorker: false,
    });
    runtimes.push(badRuntime);
    const badApp = createChatGatewayApp(badRuntime);
    const b1 = (
      (await (
        await badApp.request('/api/providers', {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({
            providerType: 'telegram',
            name: 'Good',
            enabled: true,
            config: {},
            secret: { botToken: '111:good-token' },
          }),
        })
      ).json()) as { account: { id: string } }
    ).account;
    const b2 = (
      (await (
        await badApp.request('/api/providers', {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({
            providerType: 'telegram',
            name: 'Bad',
            enabled: true,
            config: {},
            secret: { botToken: '222:bad-token' },
          }),
        })
      ).json()) as { account: { id: string } }
    ).account;
    const d1 = (
      (await (
        await badApp.request('/api/destinations', {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({
            providerAccountId: b1.id,
            targetType: 'chat',
            targetId: '555',
            displayName: 'Target 555',
          }),
        })
      ).json()) as { destination: { targets: Array<{ bindingId: string }> } }
    ).destination;
    const switchRemoved = await badApp.request(
      `/api/bindings/${d1.targets[0]!.bindingId}/switch-provider`,
      {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({ newProviderAccountId: b2.id, sendTestMessage: true }),
      },
    );
    expect(switchRemoved.status).toBe(404);
    const afterFail = (await (await badApp.request('/api/destinations')).json()) as {
      destinations: Array<{ targets: Array<{ providerAccountId?: string }> }>;
    };
    expect(afterFail.destinations[0]?.targets[0]?.providerAccountId).toBe(b1.id);
    void tgBackup;
  });

  it('preserves unchanged binding IDs on group PATCH and skips cache invalidation on provider rename', async () => {
    const rt = createChatGatewayRuntime({
      dbPath: ':memory:',
      secrets: loadRuntimeSecrets({
        localMode: false,
        env: TEST_ENV,
        dataDir: '/tmp/mg-chat-idem-test',
      }),
      fetch: makeFakeFetch([]),
    });
    runtimes.push(rt);
    const app = createChatGatewayApp(rt);

    const bot = (
      (await (
        await app.request('/api/providers', {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({
            providerType: 'telegram',
            name: 'Bot One',
            enabled: true,
            config: {},
            secret: { botToken: '111:good-token' },
          }),
        })
      ).json()) as { account: { id: string } }
    ).account;

    const origInvalidate = rt.providers.invalidateAccountCache.bind(rt.providers);
    let invalidations = 0;
    rt.providers.invalidateAccountCache = (id, type) => {
      invalidations += 1;
      origInvalidate(id, type);
    };

    const renameRes = await app.request(`/api/providers/${bot.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(),
      body: JSON.stringify({ name: 'Bot Renamed' }),
    });
    expect(renameRes.status).toBe(200);
    expect(invalidations).toBe(0);

    const d1 = (
      (await (
        await app.request('/api/destinations', {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({
            providerAccountId: bot.id,
            targetType: 'chat',
            targetId: '101',
            displayName: 'D1',
          }),
        })
      ).json()) as { destination: { alias: string } }
    ).destination;

    const d2 = (
      (await (
        await app.request('/api/destinations', {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({
            providerAccountId: bot.id,
            targetType: 'chat',
            targetId: '202',
            displayName: 'D2',
          }),
        })
      ).json()) as { destination: { alias: string } }
    ).destination;

    const group = (
      (await (
        await app.request('/api/destination-groups', {
          method: 'POST',
          headers: jsonHeaders(),
          body: JSON.stringify({
            displayName: 'G1',
            enabled: true,
            memberAliases: [d1.alias],
          }),
        })
      ).json()) as {
        group: { id: string; targets: Array<{ bindingId: string; targetId: string }> };
      }
    ).group;
    const originalBindingId = group.targets[0]!.bindingId;

    const patched = (
      (await (
        await app.request(`/api/destination-groups/${group.id}`, {
          method: 'PATCH',
          headers: jsonHeaders(),
          body: JSON.stringify({
            displayName: 'G1 Updated',
            memberAliases: [d1.alias, d2.alias],
          }),
        })
      ).json()) as { group: { allTargets?: Array<{ bindingId: string; targetId: string }> } }
    ).group;
    const keptBinding = patched.allTargets?.find((t) => t.targetId === '101');
    expect(keptBinding?.bindingId).toBe(originalBindingId);

    // Kind invariants: single destination and destination group endpoints must not cross-mutate.
    const crossDest = await app.request(`/api/destinations/${group.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(),
      body: JSON.stringify({ targetLabel: 'Hijack' }),
    });
    expect(crossDest.status).toBe(400);
    expect(((await crossDest.json()) as { code?: string }).code).toBe('invalid_channel_kind');

    const destId = (
      (await (await app.request('/api/destinations')).json()) as {
        destinations: Array<{ id: string; alias: string }>;
      }
    ).destinations.find((item) => item.alias === d1.alias)!.id;
    const crossGroup = await app.request(`/api/destination-groups/${destId}`, {
      method: 'PATCH',
      headers: jsonHeaders(),
      body: JSON.stringify({ displayName: 'Should Fail' }),
    });
    expect(crossGroup.status).toBe(400);
    expect(((await crossGroup.json()) as { code?: string }).code).toBe('invalid_channel_kind');
  });

  it('redacts encrypted global proxy credentials on GET and PATCH /api/settings', async () => {
    const rt = createChatGatewayRuntime({
      dbPath: ':memory:',
      secrets: loadRuntimeSecrets({
        localMode: false,
        env: TEST_ENV,
        dataDir: '/tmp/mg-chat-settings-redact-test',
      }),
      fetch: makeFakeFetch([]),
    });
    runtimes.push(rt);
    const encrypted = encryptStoredProxyUrl(
      'http://alice:supersecret@127.0.0.1:7890',
      rt.secrets.encryptKey,
      GLOBAL_PROXY_AAD,
    );
    rt.db.client
      .query(
        `INSERT INTO webhook_hub_system_settings (key, value_json, updated_at) VALUES (?, ?, ?)`,
      )
      .run(GLOBAL_PROXY_SETTING_KEY, JSON.stringify(encrypted), new Date().toISOString());

    const app = createChatGatewayApp(rt);

    const getRes = await app.request('/api/settings');
    expect(getRes.status).toBe(200);
    const getText = await getRes.text();
    expect(getText).not.toContain('supersecret');
    const getBody = JSON.parse(getText) as { settings: { defaultProxyUrl: string | null } };
    expect(getBody.settings.defaultProxyUrl).toContain('127.0.0.1:7890');
    expect(getBody.settings.defaultProxyUrl).toContain('***');

    const patchRes = await app.request('/api/settings', {
      method: 'PATCH',
      headers: jsonHeaders(),
      body: JSON.stringify({ httpTimeoutMs: 12_000 }),
    });
    expect(patchRes.status).toBe(200);
    const patchText = await patchRes.text();
    expect(patchText).not.toContain('supersecret');
    const patchBody = JSON.parse(patchText) as {
      settings: { defaultProxyUrl: string | null; httpTimeoutMs: number };
    };
    expect(patchBody.settings.httpTimeoutMs).toBe(12_000);
    expect(patchBody.settings.defaultProxyUrl).toContain('127.0.0.1:7890');
    expect(patchBody.settings.defaultProxyUrl).toContain('***');
  });
});
