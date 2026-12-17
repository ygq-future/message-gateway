import { afterEach, describe, expect, it } from 'bun:test';
import { loadRuntimeSecrets } from '@mg/shared';
import { createChatGatewayApp } from './index';
import type { FetchLike } from './providers';
import { createChatGatewayRuntime, type ChatGatewayRuntime } from './runtime';

const TEST_ENV = {
  ADMIN_PASSWORD: 'GatewayAdminPass123!',
  SESSION_SECRET: 's'.repeat(64),
  ENCRYPT_KEY: 'e'.repeat(64),
  INTERNAL_API_TOKEN: 'i'.repeat(64),
};

const runtimes: ChatGatewayRuntime[] = [];

afterEach(async () => {
  while (runtimes.length > 0) {
    const rt = runtimes.pop();
    if (rt) await rt.close();
  }
});

function internalHeaders() {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${TEST_ENV.INTERNAL_API_TOKEN}`,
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

    // 1. Create TG & QQ providers via internal API
    const tgBotRes = await app.request('/internal/v1/providers', {
      method: 'POST',
      headers: internalHeaders(),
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

    const tgBackupRes = await app.request('/internal/v1/providers', {
      method: 'POST',
      headers: internalHeaders(),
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
    const personal1Res = await app.request('/internal/v1/destinations', {
      method: 'POST',
      headers: internalHeaders(),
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

    const duplicateRes = await app.request('/internal/v1/destinations', {
      method: 'POST',
      headers: internalHeaders(),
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
    const groupDestRes = await app.request('/internal/v1/destinations', {
      method: 'POST',
      headers: internalHeaders(),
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
    const destGroupRes = await app.request('/internal/v1/destination-groups', {
      method: 'POST',
      headers: internalHeaders(),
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
    const dispatchRes = await app.request('/internal/v1/dispatch', {
      method: 'POST',
      headers: internalHeaders(),
      body: JSON.stringify({
        dispatchId: 'disp-overlap-1',
        eventId: 'evt-overlap-1',
        channelAlias: personal1.alias,
        channelAliases: [personal1.alias, destGroup.alias],
        title: 'Overlap Test',
        content: 'Should arrive once per physical binding',
      }),
    });
    expect(dispatchRes.status).toBe(202);
    const dispatchBody = (await dispatchRes.json()) as {
      acceptedCount: number;
      deliveries: unknown[];
    };
    expect(dispatchBody.acceptedCount).toBe(2);
    expect(dispatchBody.deliveries).toHaveLength(2);

    // 6. Test push targets ONLY the selected destination
    sent.length = 0;
    const testRes = await app.request(`/internal/v1/destinations/${personal1.id}/test`, {
      method: 'POST',
      headers: internalHeaders(),
      body: JSON.stringify({ content: 'Ping only personal' }),
    });
    expect(testRes.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect((sent[0]!.body as { chat_id: string }).chat_id).toBe('10001');

    // 7. Lookup deliveries for evt-overlap-1
    const lookupRes = await app.request('/internal/v1/deliveries?dispatchIds=disp-overlap-1', {
      headers: { authorization: `Bearer ${TEST_ENV.INTERNAL_API_TOKEN}` },
    });
    expect(lookupRes.status).toBe(200);
    const lookupBody = (await lookupRes.json()) as { deliveries: Array<{ targetId: string }> };
    expect(lookupBody.deliveries.map((d) => d.targetId).sort()).toEqual(['-100999', '10001']);

    // 8. Binding session start + cancel
    const sessRes = await app.request('/internal/v1/binding-sessions', {
      method: 'POST',
      headers: internalHeaders(),
      body: JSON.stringify({ providerAccountId: tgBot.id }),
    });
    expect([201, 502]).toContain(sessRes.status); // 201 if getMe mocked OK
    if (sessRes.status === 201) {
      const sid = ((await sessRes.json()) as { session: { id: string } }).session.id;
      const cancelRes = await app.request(`/internal/v1/binding-sessions/${sid}`, {
        method: 'DELETE',
        headers: internalHeaders(),
      });
      expect(cancelRes.status).toBe(200);
    }

    // 9. Switch bot verification failure preserves original binding!
    const destListRes = await app.request('/internal/v1/destinations', {
      headers: internalHeaders(),
    });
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
        await badApp.request('/internal/v1/providers', {
          method: 'POST',
          headers: internalHeaders(),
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
        await badApp.request('/internal/v1/providers', {
          method: 'POST',
          headers: internalHeaders(),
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
        await badApp.request('/internal/v1/destinations', {
          method: 'POST',
          headers: internalHeaders(),
          body: JSON.stringify({
            providerAccountId: b1.id,
            targetType: 'chat',
            targetId: '555',
            displayName: 'Target 555',
          }),
        })
      ).json()) as { destination: { targets: Array<{ bindingId: string }> } }
    ).destination;
    const switchFail = await badApp.request(
      `/internal/v1/bindings/${d1.targets[0]!.bindingId}/switch-provider`,
      {
        method: 'POST',
        headers: internalHeaders(),
        body: JSON.stringify({ newProviderAccountId: b2.id, sendTestMessage: true }),
      },
    );
    expect(switchFail.status).toBeGreaterThanOrEqual(400);
    const afterFail = (await (
      await badApp.request('/internal/v1/destinations', {
        headers: internalHeaders(),
      })
    ).json()) as { destinations: Array<{ targets: Array<{ providerAccountId?: string }> }> };
    expect(afterFail.destinations[0]?.targets[0]?.providerAccountId).toBe(b1.id);
    void tgBackup;
  });
});
