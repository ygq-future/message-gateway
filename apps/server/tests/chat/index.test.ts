import { afterEach, describe, expect, it } from 'bun:test';
import {
  channelAliasListResponseSchema,
  healthPayloadSchema,
  loadRuntimeSecrets,
  pushDispatchResponseSchema,
  type ChannelTargetSummary,
} from '@mg/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { channelAliases, channelBindings, deliveryJobs, quotaCounters } from '../../src/chat/db';
import { listChannelSummaries } from '../../src/chat/destinations';
import { dispatchPush } from '../../src/chat/dispatch';
import { createChatGatewayApp } from '../../src/chat';
import type { FetchLike } from '../../src/chat/providers';
import { createChatGatewayRuntime, type ChatGatewayRuntime } from '../../src/chat/runtime';

const accountEnvelopeSchema = z.object({
  ok: z.literal(true),
  account: z.object({
    id: z.string(),
    name: z.string(),
    hasSecret: z.literal(true),
  }),
});

const accountsListSchema = z.object({
  ok: z.literal(true),
  accounts: z.array(z.object({ id: z.string(), providerType: z.string() })),
});

const settingsEnvelopeSchema = z.object({
  ok: z.literal(true),
  settings: z.object({
    defaultProxyUrl: z.string().nullable(),
    qqDailyQuotaLimit: z.number(),
    qqDailyQuotaWarningThreshold: z.number(),
    httpTimeoutMs: z.number(),
  }),
});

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

interface TestHarness {
  runtime: ChatGatewayRuntime;
  app: ReturnType<typeof createChatGatewayApp>;
  setNow: (ms: number) => void;
  getNow: () => number;
}

function createTestHarness(options?: { fetch?: FetchLike; autoKickWorker?: boolean }): TestHarness {
  let nowMs = Date.parse('2026-12-10T04:00:00.000Z');
  const secrets = loadRuntimeSecrets({
    localMode: false,
    env: TEST_ENV,
    dataDir: '/tmp/mg-chat-gateway-test',
  });
  const runtime = createChatGatewayRuntime({
    dbPath: ':memory:',
    secrets,
    fetch: options?.fetch,
    now: () => nowMs,
    startWorker: false,
    autoKickWorker: options?.autoKickWorker ?? false,
  });
  runtimes.push(runtime);
  const app = createChatGatewayApp(runtime);

  return {
    runtime,
    app,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    getNow: () => nowMs,
  };
}

describe('Chat Gateway HTTP API seams (multi-account, auth, idempotent dispatch & DLQ)', () => {
  it('exposes public health probe and module routes without owning hub auth or internal endpoints', async () => {
    const { app, runtime } = createTestHarness();

    const healthRes = await app.request('/api/health');
    expect(healthRes.status).toBe(200);
    expect(healthPayloadSchema.parse(await healthRes.json()).service).toBe('chat-gateway');

    for (const modulePath of [
      '/api/provider-types',
      '/api/providers',
      '/api/channels',
      '/api/destinations',
      '/api/settings',
    ]) {
      const res = await app.request(modulePath);
      expect(res.status).toBe(200);
    }
    for (const removedPath of [
      '/api/overview',
      '/api/bindings',
      '/api/deliveries',
      '/api/quotas',
    ]) {
      expect((await app.request(removedPath)).status).toBe(404);
    }
    expect((await app.request('/api/unknown-route')).status).toBe(404);
    expect(
      (
        await app.request('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: TEST_ENV.ADMIN_PASSWORD }),
        })
      ).status,
    ).toBe(404);
    expect((await app.request('/internal/v1/channels')).status).toBe(404);
    expect(
      (
        await app.request('/internal/v1/dispatch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        })
      ).status,
    ).toBe(404);
    expect(listChannelSummaries(runtime, { includeDisabled: true, detailed: true })).toEqual([]);
  });

  it('supports multiple QQ Bot and Telegram Bot accounts under type-level abstraction, encrypts secrets, preserves blank secrets on edit, and never leaks secrets', async () => {
    const sentUrls: string[] = [];
    const sentAuthHeaders: string[] = [];
    const { app, runtime } = createTestHarness({
      fetch: (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        sentUrls.push(url);
        const h = new Headers(init?.headers);
        if (url.endsWith('/app/getAppAccessToken')) {
          const rawBody = typeof init?.body === 'string' ? init.body : '{}';
          const parsed = JSON.parse(rawBody) as {
            appId: string;
            clientSecret: string;
          };
          return Promise.resolve(
            Response.json({
              access_token: `tok:${parsed.appId}:${parsed.clientSecret}`,
              expires_in: 7200,
            }),
          );
        }
        sentAuthHeaders.push(h.get('authorization') ?? '');
        if (url.includes('telegram.org')) {
          return Promise.resolve(Response.json({ ok: true, result: { message_id: 501 } }));
        }
        return Promise.resolve(Response.json({ id: 'qq-delivered-1' }));
      },
    });

    const authHeaders = {
      'Content-Type': 'application/json',
    };

    // 1. Verify provider type abstraction metadata
    const typesRes = await app.request('/api/provider-types');
    expect(typesRes.status).toBe(200);
    const typesBody = (await typesRes.json()) as {
      ok: boolean;
      providerTypes: Array<{ type: string; multiAccount: boolean }>;
    };
    expect(typesBody.providerTypes.map((p) => p.type)).toEqual(['qq_official', 'telegram']);
    expect(typesBody.providerTypes.every((p) => p.multiAccount)).toBe(true);

    // 2. Create 2 QQ Official Bot accounts + 2 Telegram Bot accounts
    const secretsToGuard = [
      'QQ_SECRET_ALPHA_001',
      'QQ_SECRET_BETA_002',
      '101010:TG_TOKEN_ALPHA_001',
      '202020:TG_TOKEN_BETA_002',
    ];

    const createAccount = async (payload: Record<string, unknown>) => {
      const res = await app.request('/api/providers', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(201);
      const raw = await res.text();
      for (const secret of secretsToGuard) {
        expect(raw).not.toContain(secret);
      }
      expect(raw).not.toContain('secretEnc');
      return accountEnvelopeSchema.parse(JSON.parse(raw)).account;
    };
    const qqA = await createAccount({
      providerType: 'qq_official',
      name: 'Personal QQ Bot',
      config: { appId: '100001', dailyQuotaWarningThreshold: 1 },
      secret: { appSecret: 'QQ_SECRET_ALPHA_001' },
    });
    const qqB = await createAccount({
      providerType: 'qq_official',
      name: 'Group QQ Bot',
      config: { appId: '100002', dailyQuotaWarningThreshold: 5 },
      secret: { appSecret: 'QQ_SECRET_BETA_002' },
    });
    const tgA = await createAccount({
      providerType: 'telegram',
      name: 'Personal TG Bot',
      config: {},
      secret: { botToken: '101010:TG_TOKEN_ALPHA_001' },
      proxyUrl: 'http://127.0.0.1:7890',
    });
    const tgB = await createAccount({
      providerType: 'telegram',
      name: 'Ops TG Bot',
      config: { disableNotification: true },
      secret: { botToken: '202020:TG_TOKEN_BETA_002' },
    });

    // 3. List all accounts & filter by providerType (never leaking secrets)
    const listAllRes = await app.request('/api/providers');
    const listAllText = await listAllRes.text();
    for (const secret of secretsToGuard) {
      expect(listAllText).not.toContain(secret);
    }
    expect(accountsListSchema.parse(JSON.parse(listAllText)).accounts).toHaveLength(4);

    const listQqRes = await app.request('/api/providers?providerType=qq_official');
    expect(accountsListSchema.parse(await listQqRes.json()).accounts).toHaveLength(2);

    // 4. Patch qqA leaving secret blank -> preserves original encrypted secret
    const patchBlankRes = await app.request(`/api/providers/${qqA.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Personal QQ Bot Renamed',
        secret: { appSecret: '   ' },
      }),
    });
    expect(patchBlankRes.status).toBe(200);
    const patchBlankText = await patchBlankRes.text();
    expect(patchBlankText).not.toContain('QQ_SECRET_ALPHA_001');
    expect(accountEnvelopeSchema.parse(JSON.parse(patchBlankText)).account.name).toBe(
      'Personal QQ Bot Renamed',
    );
    const nowIso = new Date(Date.now()).toISOString();
    const channelId = 'ch-important-alert';
    runtime.db.db
      .insert(channelAliases)
      .values({
        id: channelId,
        alias: 'important_alert',
        displayName: 'Important Alerts',
        description: 'Fan-out across 2 QQ bots and 2 TG bots',
        kind: 'group',
        enabled: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
    const memberAliases: string[] = [];
    for (const [idx, bindingPayload] of [
      { providerAccountId: qqA.id, targetType: 'c2c', targetId: 'OPENID_A', targetLabel: 'Me' },
      {
        providerAccountId: qqB.id,
        targetType: 'group',
        targetId: 'GROUP_B',
        targetLabel: 'Family Group',
      },
      { providerAccountId: tgA.id, targetType: 'chat', targetId: '10001', targetLabel: 'TG Me' },
      {
        providerAccountId: tgB.id,
        targetType: 'chat',
        targetId: '-100200',
        targetLabel: 'TG Ops',
      },
    ].entries()) {
      runtime.db.db
        .insert(channelBindings)
        .values({
          id: `bind-multi-${idx}`,
          channelAliasId: channelId,
          providerAccountId: bindingPayload.providerAccountId,
          targetType: bindingPayload.targetType,
          targetId: bindingPayload.targetId,
          targetLabel: bindingPayload.targetLabel,
          enabled: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
      memberAliases.push(bindingPayload.targetId);
    }
    void memberAliases;

    // 5b. Invalid targetType for provider type must be rejected via destinations API
    const badDestRes = await app.request('/api/destinations', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        providerAccountId: qqA.id,
        targetType: 'chat',
        targetId: '12345',
      }),
    });
    expect(badDestRes.status).toBe(400);

    // 6. Verify channel discovery reflects all 4 bindings
    const parsedChannels = channelAliasListResponseSchema.parse({
      ok: true,
      channels: listChannelSummaries(runtime),
    });
    const [channel] = parsedChannels.channels;
    expect(parsedChannels.channels).toHaveLength(1);
    expect(channel).toMatchObject({
      alias: 'important_alert',
      displayName: 'Important Alerts',
      description: 'Fan-out across 2 QQ bots and 2 TG bots',
      enabled: true,
      bindingCount: 4,
      providers: ['qq_official', 'telegram'],
    });
    // Bindings share one creation timestamp, so discovery order is id-based; compare as a set.
    const byTargetId = (a: ChannelTargetSummary, b: ChannelTargetSummary) =>
      a.targetId.localeCompare(b.targetId);
    const expectedTargets: ChannelTargetSummary[] = [
      {
        targetType: 'c2c',
        targetId: 'OPENID_A',
        label: 'Me',
        providerType: 'qq_official',
        accountName: 'Personal QQ Bot Renamed',
      },
      {
        targetType: 'group',
        targetId: 'GROUP_B',
        label: 'Family Group',
        providerType: 'qq_official',
        accountName: 'Group QQ Bot',
      },
      {
        targetType: 'chat',
        targetId: '10001',
        label: 'TG Me',
        providerType: 'telegram',
        accountName: 'Personal TG Bot',
      },
      {
        targetType: 'chat',
        targetId: '-100200',
        label: 'TG Ops',
        providerType: 'telegram',
        accountName: 'Ops TG Bot',
      },
    ];
    expect([...(channel?.targets ?? [])].sort(byTargetId)).toEqual(
      expectedTargets.sort(byTargetId),
    );

    // 7. Dispatch once + duplicate dispatch with same dispatchId -> idempotent (no duplicate deliveries)
    const dispatchBody = {
      dispatchId: 'disp-multi-001',
      eventId: 'evt-001',
      channelAlias: 'important_alert',
      title: 'Critical Alert',
      content: 'Database failover completed.',
      format: 'markdown',
      urgency: 'critical',
    };

    const firstDispatchRes = dispatchPush(runtime, dispatchBody, 'req-001');
    expect(firstDispatchRes.status).toBe(202);
    const firstDispatch = pushDispatchResponseSchema.parse(firstDispatchRes.data);
    expect(firstDispatch.acceptedCount).toBe(4);
    expect(firstDispatch.deduplicatedCount).toBe(0);
    expect(firstDispatch.deliveries.every((d) => d.status === 'queued')).toBe(true);

    const dupDispatchRes = dispatchPush(runtime, dispatchBody, 'req-002');
    expect(dupDispatchRes.status).toBe(202);
    const dupDispatch = pushDispatchResponseSchema.parse(dupDispatchRes.data);
    expect(dupDispatch.acceptedCount).toBe(0);
    expect(dupDispatch.deduplicatedCount).toBe(4);
    expect(dupDispatch.deliveries.every((d) => d.status === 'deduplicated')).toBe(true);

    // 8. Execute queued deliveries -> each of the 4 accounts uses its own credentials
    expect(await runtime.worker.processOnce()).toBe(4);
    expect(sentAuthHeaders).toContain('QQBot tok:100001:QQ_SECRET_ALPHA_001');
    expect(sentAuthHeaders).toContain('QQBot tok:100002:QQ_SECRET_BETA_002');
    expect(sentUrls.some((u) => u.includes('101010%3ATG_TOKEN_ALPHA_001'))).toBe(true);
    expect(sentUrls.some((u) => u.includes('202020%3ATG_TOKEN_BETA_002'))).toBe(true);

    // 9. Verify independent daily quota counters for both QQ Bots
    const quotaRows = runtime.db.db.select().from(quotaCounters).all();
    expect(quotaRows).toHaveLength(2);
    const quotaA = quotaRows.find((q) => q.providerAccountId === qqA.id);
    const quotaB = quotaRows.find((q) => q.providerAccountId === qqB.id);
    expect(quotaA?.sentCount).toBe(1);
    expect(quotaA?.warningTriggered).toBe(true);
    expect(quotaB?.sentCount).toBe(1);
    expect(quotaB?.warningTriggered).toBe(false);

    // 10. Rotate qqA's secret -> invalidates cached QQ access_token and uses rotated secret on next dispatch
    const rotateRes = await app.request(`/api/providers/${qqA.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        secret: { appSecret: 'QQ_SECRET_ALPHA_ROTATED' },
      }),
    });
    expect(rotateRes.status).toBe(200);
    expect(await rotateRes.text()).not.toContain('QQ_SECRET_ALPHA_ROTATED');

    const rotatedDispatchRes = dispatchPush(runtime, {
      dispatchId: 'disp-multi-002',
      channelAlias: 'important_alert',
      content: 'After secret rotation',
      format: 'text',
    });
    expect(rotatedDispatchRes.status).toBe(202);
    expect(await runtime.worker.processOnce()).toBe(4);
    expect(sentAuthHeaders).toContain('QQBot tok:100001:QQ_SECRET_ALPHA_ROTATED');
  });
  it('exposes dead-letter deliveries and succeeds when redriven via HTTP Admin API + validates settings', async () => {
    let failUpstream = true;
    const { app, runtime, setNow, getNow } = createTestHarness({
      fetch: () => {
        if (failUpstream) {
          return Promise.resolve(
            Response.json(
              { ok: false, error_code: 502, description: 'Bad Gateway' },
              { status: 502 },
            ),
          );
        }
        return Promise.resolve(Response.json({ ok: true, result: { message_id: 888 } }));
      },
    });

    const authHeaders = {
      'Content-Type': 'application/json',
    };

    // Validate settings endpoint rejects warningThreshold > limit and accepts valid updates
    const invalidSettingsRes = await app.request('/api/settings', {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ qqDailyQuotaLimit: 500, qqDailyQuotaWarningThreshold: 600 }),
    });
    expect(invalidSettingsRes.status).toBe(400);

    const validSettingsRes = await app.request('/api/settings', {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ qqDailyQuotaWarningThreshold: 750 }),
    });
    expect(validSettingsRes.status).toBe(200);
    expect(
      settingsEnvelopeSchema.parse(await validSettingsRes.json()).settings
        .qqDailyQuotaWarningThreshold,
    ).toBe(750);

    // Seed Telegram account + alias + binding
    const accRes = await app.request('/api/providers', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        providerType: 'telegram',
        name: 'DLQ TG Bot',
        secret: { botToken: '777777:DLQ_TOKEN' },
      }),
    });
    const accId = accountEnvelopeSchema.parse(await accRes.json()).account.id;

    const destRes = await app.request('/api/destinations', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        providerAccountId: accId,
        targetType: 'chat',
        targetId: '12345',
        alias: 'dlq_test',
        displayName: 'DLQ Test',
      }),
    });
    expect(destRes.status).toBe(201);
    const chId = ((await destRes.json()) as { destination: { id: string } }).destination.id;

    const dispRes = dispatchPush(runtime, {
      dispatchId: 'disp-dlq-http-1',
      channelAlias: 'dlq_test',
      content: 'Will fail 5 times then succeed',
      format: 'text',
    });
    expect(dispRes.status).toBe(202);
    const jobId = pushDispatchResponseSchema.parse(dispRes.data).deliveries[0]?.deliveryJobId ?? '';
    expect(jobId.length).toBeGreaterThan(0);

    // Exhaust all 5 attempts across backoff intervals
    const delays = [5_000, 30_000, 120_000, 600_000, 0];
    for (const delay of delays) {
      expect(await runtime.worker.processOnce()).toBe(1);
      if (delay > 0) setNow(getNow() + delay);
    }

    const deadRows = runtime.db.db
      .select()
      .from(deliveryJobs)
      .where(eq(deliveryJobs.status, 'dead_letter'))
      .all();
    expect(deadRows).toHaveLength(1);
    expect(deadRows[0]?.id).toBe(jobId);
    expect(deadRows[0]?.attemptCount).toBe(5);

    // Upstream recovers -> manual redrive via HTTP endpoint succeeds
    failUpstream = false;
    const redriveRes = await app.request(`/api/deliveries/${jobId}/redrive`, {
      method: 'POST',
    });
    expect(redriveRes.status).toBe(200);
    await runtime.worker.flush();

    const detailRow = runtime.db.db
      .select()
      .from(deliveryJobs)
      .where(eq(deliveryJobs.id, jobId))
      .get();
    expect(detailRow?.status).toBe('delivered');
    expect(detailRow?.providerMessageId).toBe('888');

    // Redriving an already delivered job must return 409 Conflict
    const repeatRedriveRes = await app.request(`/api/deliveries/${jobId}/redrive`, {
      method: 'POST',
    });
    expect(repeatRedriveRes.status).toBe(409);

    // Batch redrive via POST /api/deliveries/redrive recovers multiple dead letters
    failUpstream = true;
    for (const dispId of ['disp-batch-1', 'disp-batch-2']) {
      const res = dispatchPush(runtime, {
        dispatchId: dispId,
        channelAlias: 'dlq_test',
        content: `Batch item ${dispId}`,
        format: 'text',
      });
      expect(res.status).toBe(202);
    }
    for (const delay of delays) {
      expect(await runtime.worker.processOnce()).toBe(2);
      if (delay > 0) setNow(getNow() + delay);
    }

    failUpstream = false;
    const batchRedriveRes = await app.request('/api/deliveries/redrive', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ status: 'dead_letter', channelAlias: 'dlq_test' }),
    });
    expect(batchRedriveRes.status).toBe(200);
    const batchBody = (await batchRedriveRes.json()) as {
      ok: boolean;
      redrivenCount: number;
      ids: string[];
    };
    expect(batchBody.redrivenCount).toBe(2);
    expect(batchBody.ids).toHaveLength(2);
    await runtime.worker.flush();

    const allDeliveries = runtime.db.db.select().from(deliveryJobs).all();
    expect(allDeliveries).toHaveLength(3);
    expect(allDeliveries.filter((j) => j.status === 'delivered')).toHaveLength(3);
    expect(allDeliveries.filter((j) => j.status === 'dead_letter')).toHaveLength(0);

    // Deleting a provider account cascades its bindings while preserving historical deliveries
    const deleteAccRes = await app.request(`/api/providers/${accId}`, {
      method: 'DELETE',
    });
    expect(deleteAccRes.status).toBe(200);

    const remainingBindings = runtime.db.db
      .select()
      .from(channelBindings)
      .where(eq(channelBindings.channelAliasId, chId))
      .all();
    expect(remainingBindings).toHaveLength(0);

    const preservedJob = runtime.db.db
      .select()
      .from(deliveryJobs)
      .where(eq(deliveryJobs.id, jobId))
      .get();
    expect(preservedJob?.id).toBe(jobId);
  });

  it('serves health directly from the module app without binding a listener', async () => {
    const secrets = loadRuntimeSecrets({
      localMode: false,
      env: TEST_ENV,
      dataDir: '/tmp/mg-chat-gateway-test',
    });
    const runtime = createChatGatewayRuntime({
      dbPath: ':memory:',
      secrets,
      startWorker: false,
    });
    runtimes.push(runtime);
    const app = createChatGatewayApp(runtime);
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    expect(healthPayloadSchema.parse(await res.json()).service).toBe('chat-gateway');
  });
});
