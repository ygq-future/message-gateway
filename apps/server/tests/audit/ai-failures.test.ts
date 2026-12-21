import { describe, expect, it } from 'bun:test';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonicalEventSchema, openSqliteDatabase, type CanonicalEvent } from '@mg/shared';
import { eq } from 'drizzle-orm';
import {
  aiFailures,
  openWebhookHubDatabase,
  WEBHOOK_HUB_MIGRATIONS,
  WEBHOOK_HUB_MIGRATIONS_TABLE,
} from '../../src/db';
import { setAiMasterSwitch, setAiPolicy } from '../../src/ai/providers';
import { runAiPipeline } from '../../src/ai/pipeline';
import type { AiModule, AiPatch, FetchLike } from '../../src/ai/types';
import type { WebhookHubRuntime } from '../../src/runtime';
import {
  clearAiFailures,
  countAiFailures,
  deleteAiFailure,
  getAiFailureRetentionDays,
  listAiFailures,
  readAiFailure,
  recordAiFailure,
  setAiFailureRetentionDays,
} from '../../src/audit/ai-failures';
import { runAuditRetentionPass } from '../../src/audit/retention';
import { createRoutingRule } from '../../src/routing/store';
import { routingRuleInputSchema } from '../../src/routing/types';
import {
  adminCookieHeader,
  createTestAdminApp,
  createTestRuntime,
  qualifyAiProvider,
  seedQualifiedAiProvider,
  seedSource,
  TEST_ENCRYPT_KEY,
} from '../testing';

const NOW_MS = 1_700_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const OTP = '482913';

function adminHeaders(): Record<string, string> {
  return { 'content-type': 'application/json', cookie: adminCookieHeader(NOW_MS) };
}

function makeEvent(overrides: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-failure-1',
    idempotencyKey: 'idem-failure-1',
    sourceType: 'sms',
    sourceKey: 'android-sms',
    occurredAt: '2026-12-11T01:00:00.000Z',
    receivedAt: '2026-12-11T01:00:01.000Z',
    sender: { name: 'Bank', address: 'alerts@example.com' },
    title: '登录验证',
    content: `验证码 ${OTP}，5 分钟内有效。`,
    tags: [],
    metadata: {},
    ...overrides,
  });
}

function chatResponse(content: string, status = 200): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function seedProvider(runtime: WebhookHubRuntime): void {
  seedQualifiedAiProvider(runtime, { timeoutMs: 8000 }, { enableMaster: false, nowMs: NOW_MS });
}

interface FailureListEnvelope {
  ok: boolean;
  items: Array<{
    id: string;
    providerName: string;
    model: string;
    kind: string;
    status: string;
    eventId: string | null;
    httpStatus: number | null;
    latencyMs: number;
    error: string;
    hasResponse: boolean;
  }>;
  total: number;
}

interface FailureDetailEnvelope {
  ok: boolean;
  failure: {
    systemPrompt: string;
    userMessage: string;
    rawResponse: string | null;
    status: string;
  };
}

interface DeletedEnvelope {
  ok: boolean;
  deleted: number;
}

async function readList(response: Response): Promise<FailureListEnvelope> {
  return (await response.json()) as FailureListEnvelope;
}

describe('AI failure history storage', () => {
  it('upgrades an existing database that predates the failure table', () => {
    const file = path.join(os.tmpdir(), `mg-hub-ai-failure-${crypto.randomUUID()}.db`);
    try {
      const legacy = openSqliteDatabase({
        path: file,
        migrations: {
          migrations: WEBHOOK_HUB_MIGRATIONS.slice(0, 11),
          migrationsTable: WEBHOOK_HUB_MIGRATIONS_TABLE,
        },
      });
      legacy.close();

      const handle = openWebhookHubDatabase(file);
      try {
        const id = recordAiFailure(handle, {
          kind: 'analysis',
          status: 'http_error',
          provider: { id: 'node-1', name: 'Primary', model: 'mock-1' },
          latencyMs: 12,
          error: 'HTTP 500',
          systemPrompt: 'S',
          userMessage: 'U',
          rawResponse: 'R',
          encryptKey: TEST_ENCRYPT_KEY,
          nowMs: NOW_MS,
        });
        expect(id).toBeDefined();
        expect(countAiFailures(handle)).toBe(1);
      } finally {
        handle.close();
      }
    } finally {
      // Drizzle statements can stay reachable until the test stack has unwound on Windows.
      if (process.platform === 'win32') Bun.gc(true);
      for (const suffix of ['', '-shm', '-wal']) rmSync(file + suffix, { force: true });
    }
  });

  it('seals prompts and the provider body, and never exposes them in the list projection', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const id = recordAiFailure(runtime.db, {
        kind: 'analysis',
        status: 'http_error',
        provider: { id: 'node-1', name: 'Primary', model: 'mock-1' },
        eventId: 'evt-1',
        sourceKey: 'android-sms',
        httpStatus: 503,
        latencyMs: 812,
        error: 'HTTP 503 for Bearer echoed-api-key',
        providerApiKey: 'echoed-api-key',
        systemPrompt: 'SYSTEM PROMPT',
        userMessage: '{"text":"验证码 {{OTP_abc}}"}',
        rawResponse: 'upstream exploded',
        encryptKey: TEST_ENCRYPT_KEY,
        nowMs: NOW_MS,
      });
      if (!id) throw new Error('Expected a stored failure id');

      const { items, total } = listAiFailures(runtime.db, { limit: 10, offset: 0 });
      expect(total).toBe(1);
      expect(items[0]).toMatchObject({
        providerName: 'Primary',
        model: 'mock-1',
        status: 'http_error',
        httpStatus: 503,
        hasResponse: true,
      });
      // The list is metadata only: sealed material never leaves the detail endpoint.
      expect(items[0]?.error).toBe('HTTP 503 for Bearer [REDACTED]');
      expect(JSON.stringify(items)).not.toContain('SYSTEM PROMPT');
      expect(JSON.stringify(items)).not.toContain('upstream exploded');

      const detail = readAiFailure(runtime.db, id, TEST_ENCRYPT_KEY);
      expect(detail?.systemPrompt).toBe('SYSTEM PROMPT');
      expect(detail?.userMessage).toContain('{{OTP_abc}}');
      expect(detail?.rawResponse).toBe('upstream exploded');

      const row = runtime.db.db.select().from(aiFailures).where(eq(aiFailures.id, id)).get();
      expect(row?.promptEnc).not.toContain('SYSTEM PROMPT');
      expect(row?.responseEnc).not.toContain('upstream exploded');
    } finally {
      runtime.close();
    }
  });

  it('projects list rows without the sealed blobs and flags whether a body exists', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const base = {
        kind: 'analysis' as const,
        provider: { id: 'node-1', name: 'Primary', model: 'mock-1' },
        latencyMs: 3,
        error: 'failed',
        systemPrompt: 'S',
        userMessage: 'U',
        encryptKey: TEST_ENCRYPT_KEY,
        nowMs: NOW_MS,
      };
      recordAiFailure(runtime.db, { ...base, status: 'http_error', rawResponse: 'body' });
      recordAiFailure(runtime.db, { ...base, status: 'timeout' });

      const { items } = listAiFailures(runtime.db, { limit: 10, offset: 0 });
      expect(items).toHaveLength(2);
      // The list never carries the encrypted columns; only the derived presence flag.
      for (const item of items) {
        expect(Object.hasOwn(item, 'promptEnc')).toBe(false);
        expect(Object.hasOwn(item, 'responseEnc')).toBe(false);
      }
      expect(items.map((item) => item.hasResponse).sort()).toEqual([false, true]);
    } finally {
      runtime.close();
    }
  });

  it('stores nothing while retention is off and purges stored rows when switched off', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      expect(getAiFailureRetentionDays(runtime.db)).toBe(7);
      setAiFailureRetentionDays(runtime.db, 0, NOW_MS);
      const skipped = recordAiFailure(runtime.db, {
        kind: 'analysis',
        status: 'timeout',
        provider: { id: 'node-1', name: 'Primary', model: 'mock-1' },
        latencyMs: 1,
        error: 'timeout',
        systemPrompt: 's',
        userMessage: 'u',
        encryptKey: TEST_ENCRYPT_KEY,
        nowMs: NOW_MS,
      });
      expect(skipped).toBeUndefined();
      expect(countAiFailures(runtime.db)).toBe(0);

      setAiFailureRetentionDays(runtime.db, 7, NOW_MS);
      recordAiFailure(runtime.db, {
        kind: 'probe',
        status: 'request_error',
        provider: { id: 'node-1', name: 'Primary', model: 'mock-1' },
        latencyMs: 5,
        error: 'connect failed',
        systemPrompt: 's',
        userMessage: 'u',
        encryptKey: TEST_ENCRYPT_KEY,
        nowMs: NOW_MS,
      });
      expect(countAiFailures(runtime.db)).toBe(1);
      setAiFailureRetentionDays(runtime.db, 0, NOW_MS);
      expect(countAiFailures(runtime.db)).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('shortens existing deadlines and purges overdue requests when retention changes', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      setAiFailureRetentionDays(runtime.db, 30, NOW_MS);
      for (const age of [8, 2]) {
        recordAiFailure(runtime.db, {
          kind: 'analysis',
          status: 'timeout',
          provider: { id: 'node-1', name: 'Primary', model: 'mock-1' },
          latencyMs: 1000,
          error: 'timeout',
          systemPrompt: 's',
          userMessage: 'u',
          encryptKey: TEST_ENCRYPT_KEY,
          nowMs: NOW_MS - age * DAY_MS,
        });
      }
      setAiFailureRetentionDays(runtime.db, 7, NOW_MS);
      expect(countAiFailures(runtime.db)).toBe(1);
      setAiFailureRetentionDays(runtime.db, 14, NOW_MS);
      const { items } = listAiFailures(runtime.db, { limit: 10, offset: 0 });
      expect(items[0]?.expiresAt).toBe(NOW_MS + 5 * DAY_MS);
    } finally {
      runtime.close();
    }
  });

  it('prunes expired rows during the retention pass and honours explicit deletes', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const input = {
        kind: 'analysis' as const,
        status: 'parse_error' as const,
        provider: { id: 'node-1', name: 'Primary', model: 'mock-1' },
        latencyMs: 5,
        error: 'bad json',
        systemPrompt: 's',
        userMessage: 'u',
        encryptKey: TEST_ENCRYPT_KEY,
      };
      const first = recordAiFailure(runtime.db, { ...input, nowMs: NOW_MS });
      recordAiFailure(runtime.db, { ...input, nowMs: NOW_MS });
      if (!first) throw new Error('Expected a stored failure id');

      expect(deleteAiFailure(runtime.db, first)).toBe(1);
      expect(countAiFailures(runtime.db)).toBe(1);

      const pass = runAuditRetentionPass(runtime.db, NOW_MS + 8 * DAY_MS);
      expect(pass.aiFailuresDeleted).toBe(1);
      expect(countAiFailures(runtime.db)).toBe(0);
      expect(clearAiFailures(runtime.db)).toBe(0);
    } finally {
      runtime.close();
    }
  });
});

describe('AI failure history from the pipeline', () => {
  it('records a failed exchange with the exact prompt, redacted user message and raw response', async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(new Response('upstream down', { status: 503 }));
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      seedProvider(runtime);

      const result = await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        fetchImpl,
        now: () => NOW_MS,
      });
      expect(result.status).toBe('http_error');

      const { items } = listAiFailures(runtime.db, { limit: 10, offset: 0 });
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        kind: 'analysis',
        status: 'http_error',
        httpStatus: 503,
        eventId: 'evt-failure-1',
        sourceKey: 'android-sms',
      });

      const first = items[0];
      if (!first) throw new Error('Expected a stored failure');
      const detail = readAiFailure(runtime.db, first.id, TEST_ENCRYPT_KEY);
      if (!detail) throw new Error('Expected the failure detail');
      // The complete system prompt, including every fixed clause and the operator policy.
      expect(detail.systemPrompt).toContain('You triage personal notifications');
      expect(detail.systemPrompt).toContain('Copy placeholders verbatim');
      expect(detail.systemPrompt).toContain('Urgency:');
      // The user message is the placeholder-safe copy that actually crossed the boundary.
      expect(detail.userMessage).toContain('{{OTP_');
      expect(detail.userMessage).not.toContain(OTP);
      expect(detail.rawResponse).toBe('upstream down');
      // No credentials ever reach the stored prompt copy.
      expect(detail.systemPrompt).not.toContain('provider-secret');
      expect(detail.userMessage).not.toContain('provider-secret');
    } finally {
      runtime.close();
    }
  });

  it('records unparsable provider bodies as parse failures with the raw text', async () => {
    const fetchImpl: FetchLike = () => Promise.resolve(chatResponse('not-json-at-all'));
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      seedProvider(runtime);
      const result = await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        fetchImpl,
        now: () => NOW_MS,
      });
      expect(result.status).toBe('parse_error');

      const { items } = listAiFailures(runtime.db, { limit: 10, offset: 0 });
      const first = items[0];
      if (!first) throw new Error('Expected a stored failure');
      expect(first.status).toBe('parse_error');
      expect(readAiFailure(runtime.db, first.id, TEST_ENCRYPT_KEY)?.rawResponse).toContain(
        'not-json-at-all',
      );
    } finally {
      runtime.close();
    }
  });

  it('parses a long successful response in full and keeps the history empty', async () => {
    // A long but valid reply must survive the capture path unchanged: reading a capped prefix and
    // parsing that would turn a healthy node into a false parse failure.
    const longSummary = 'x'.repeat(200_000);
    const longBody = JSON.stringify({
      choices: [
        {
          message: {
            content: JSON.stringify({
              shouldNotify: true,
              urgency: 'normal',
              category: 'other',
              title: 'long',
              summary: longSummary,
              reason: 'long reply',
              tags: [],
            }),
          },
        },
      ],
    });
    expect(longBody.length).toBeGreaterThan(100_000);

    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        new Response(longBody, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      seedProvider(runtime);
      const result = await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        fetchImpl,
        now: () => NOW_MS,
      });
      // The whole 100k+ body was read and parsed: a capped read would have thrown a parse error.
      expect(result.status).toBe('ok');
      expect(result.patch).toBeDefined();
      // The long summary came through intact up to the schema cap; nothing was cut by the read.
      expect(result.patch?.summary.startsWith('x'.repeat(4000))).toBe(true);
      expect(countAiFailures(runtime.db)).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('keeps a long failed response whole so the operator sees the real body', async () => {
    const longBody = 'e'.repeat(120_000);
    const fetchImpl: FetchLike = () => Promise.resolve(new Response(longBody, { status: 500 }));
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      seedProvider(runtime);
      const result = await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        fetchImpl,
        now: () => NOW_MS,
      });
      expect(result.status).toBe('http_error');
      const { items } = listAiFailures(runtime.db, { limit: 10, offset: 0 });
      const first = items[0];
      if (!first) throw new Error('Expected a stored failure');
      const detail = readAiFailure(runtime.db, first.id, TEST_ENCRYPT_KEY);
      expect(detail?.rawResponse).toHaveLength(120_000);
      expect(detail?.rawResponse?.endsWith('eeee')).toBe(true);
    } finally {
      runtime.close();
    }
  });

  it('never leaks an API key the provider echoes back inside the failed response', async () => {
    // Some gateways echo the request (including the bearer key) in an error body. The raw copy is
    // exactly what the node returned, but the list projection and error text must stay clean.
    const echoed = JSON.stringify({
      error: 'invalid request',
      authorization: 'Bearer provider-secret',
    });
    const fetchImpl: FetchLike = () => Promise.resolve(new Response(echoed, { status: 401 }));
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      seedProvider(runtime);
      await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        fetchImpl,
        now: () => NOW_MS,
      });

      const { items } = listAiFailures(runtime.db, { limit: 10, offset: 0 });
      const first = items[0];
      if (!first) throw new Error('Expected a stored failure');
      // The list stays metadata-only and the operator-facing error never embeds the body.
      expect(JSON.stringify(items)).not.toContain('provider-secret');
      expect(first.error).not.toContain('provider-secret');

      const row = runtime.db.db.select().from(aiFailures).where(eq(aiFailures.id, first.id)).get();
      // The sealed copy is what the provider actually sent, minus our own credential.
      expect(row?.responseEnc).not.toContain('provider-secret');
      expect(row?.promptEnc).not.toContain('provider-secret');
      const detail = readAiFailure(runtime.db, first.id, TEST_ENCRYPT_KEY);
      // The decrypted copy is scrubbed too: a provider echo must not re-expose the key.
      expect(detail?.rawResponse).not.toContain('provider-secret');
      expect(detail?.rawResponse).toContain('[REDACTED]');
      // Everything else the node said is preserved for diagnosis.
      expect(detail?.rawResponse).toContain('invalid request');
    } finally {
      runtime.close();
    }
  });

  it('never stores successful exchanges and keeps skipped runs free of writes', async () => {
    const successModule: AiModule = {
      id: 'stub',
      run(): Promise<AiPatch> {
        return Promise.resolve({
          shouldNotify: true,
          urgency: 'normal',
          category: 'other',
          title: 'ok',
          summary: 'ok',
          keyPoints: [],
          actions: [],
          reason: 'ok',
          tags: [],
        });
      },
    };
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => Promise.resolve(chatResponse('{"shouldNotify":true}')),
    });
    try {
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      seedProvider(runtime);
      const ok = await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        module: successModule,
        now: () => NOW_MS,
      });
      expect(ok.status).toBe('ok');
      expect(countAiFailures(runtime.db)).toBe(0);

      const skipped = await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        policy: 'skip_fast_path',
        now: () => NOW_MS,
      });
      expect(skipped.status).toBe('skipped');
      expect(countAiFailures(runtime.db)).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('leaves the Dry-Run workbench with zero failure rows', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: () => Promise.resolve(new Response('down', { status: 500 })),
    });
    try {
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      seedProvider(runtime);
      seedSource(runtime, {
        key: 'android-sms',
        name: 'Android SMS',
        sourceType: 'sms',
        auth: { type: 'none' },
        trustedInternal: true,
        adapter: { type: 'generic_json', mapping: { contentPath: 'text' } },
      });
      createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'Alert route',
          targetChannelAlias: 'alerts',
          messageTemplate: '{{event.content}}',
        }),
        NOW_MS,
      );

      const app = createTestAdminApp(runtime);
      const response = await app.request('/api/dry-run', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          sourceKey: 'android-sms',
          rawBody: JSON.stringify({ text: `Your code is ${OTP}` }),
          aiMode: 'live',
        }),
      });
      expect(response.status).toBe(200);
      const payload = (await response.json()) as { stages: { ai: { status: string } } };
      expect(payload.stages.ai.status).toBe('http_error');
      // Dry-Run stays a pure preview: the failure is shown in the result, never persisted.
      expect(countAiFailures(runtime.db)).toBe(0);
    } finally {
      runtime.close();
    }
  });
});

describe('AI failure history admin API', () => {
  it('lists, decrypts, filters and deletes failed exchanges without leaking secrets', async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(new Response('bad gateway', { status: 502 }));
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      const app = createTestAdminApp(runtime);
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      seedProvider(runtime);

      // A failed connectivity probe and a failed analysis both land in the same history.
      const providerList = await app.request('/api/ai/providers', { headers: adminHeaders() });
      const providers = (await providerList.json()) as { providers: Array<{ id: string }> };
      const providerId = providers.providers[0]?.id;
      if (!providerId) throw new Error('Expected a seeded provider');
      const probe = await app.request(`/api/ai/providers/${providerId}/test`, {
        method: 'POST',
        headers: adminHeaders(),
      });
      expect(probe.status).toBe(200);
      qualifyAiProvider(runtime, providerId, NOW_MS);

      await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        fetchImpl,
        now: () => NOW_MS,
      });

      const listRes = await app.request('/api/ai/failures', { headers: adminHeaders() });
      expect(listRes.status).toBe(200);
      const list = await readList(listRes);
      expect(list.total).toBe(2);
      expect(list.items.map((item) => item.kind).sort()).toEqual(['analysis', 'probe']);
      expect(list.items.every((item) => item.status === 'http_error')).toBe(true);
      expect(list.items.every((item) => item.httpStatus === 502)).toBe(true);
      expect(JSON.stringify(list)).not.toContain('bad gateway');
      expect(JSON.stringify(list)).not.toContain('provider-secret');

      const probeOnly = await app.request('/api/ai/failures?kind=probe', {
        headers: adminHeaders(),
      });
      expect((await readList(probeOnly)).total).toBe(1);

      const searched = await app.request('/api/ai/failures?query=mock-1', {
        headers: adminHeaders(),
      });
      expect((await readList(searched)).total).toBe(2);

      const analysisItem = list.items.find((item) => item.kind === 'analysis');
      if (!analysisItem) throw new Error('Expected an analysis failure');
      const detailRes = await app.request(`/api/ai/failures/${analysisItem.id}`, {
        headers: adminHeaders(),
      });
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as FailureDetailEnvelope;
      expect(detail.failure.systemPrompt).toContain('You triage personal notifications');
      expect(detail.failure.userMessage).toContain('{{OTP_');
      expect(detail.failure.rawResponse).toBe('bad gateway');
      expect(JSON.stringify(detail)).not.toContain('provider-secret');

      const deleteRes = await app.request(`/api/ai/failures/${analysisItem.id}`, {
        method: 'DELETE',
        headers: adminHeaders(),
      });
      expect(deleteRes.status).toBe(200);
      const deletedOne = (await deleteRes.json()) as DeletedEnvelope;
      expect(deletedOne.deleted).toBe(1);

      const probeItem = list.items.find((item) => item.kind === 'probe');
      if (!probeItem) throw new Error('Expected a probe failure');
      const deleteProbe = await app.request(`/api/ai/failures/${probeItem.id}`, {
        method: 'DELETE',
        headers: adminHeaders(),
      });
      expect(deleteProbe.status).toBe(200);
      expect(countAiFailures(runtime.db)).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('exposes retention settings and refuses an unsupported window', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const initial = await app.request('/api/ai/failures/settings', { headers: adminHeaders() });
      expect(initial.status).toBe(200);
      expect(await initial.json()).toMatchObject({ ok: true, retentionDays: 7 });

      const updated = await app.request('/api/ai/failures/settings', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ retentionDays: 3 }),
      });
      expect(updated.status).toBe(200);
      expect(await updated.json()).toMatchObject({ ok: true, retentionDays: 3 });

      const rejected = await app.request('/api/ai/failures/settings', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ retentionDays: 2 }),
      });
      expect(rejected.status).toBe(400);
      expect(getAiFailureRetentionDays(runtime.db)).toBe(3);
    } finally {
      runtime.close();
    }
  });

  it('records the operator policy wording in the stored system prompt', async () => {
    const fetchImpl: FetchLike = () => Promise.resolve(new Response('down', { status: 500 }));
    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      setAiMasterSwitch(runtime.db, true, NOW_MS);
      seedProvider(runtime);
      setAiPolicy(runtime.db, { extra: 'Prefer terse Chinese summaries.' }, NOW_MS);
      await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        fetchImpl,
        now: () => NOW_MS,
      });
      const { items } = listAiFailures(runtime.db, { limit: 10, offset: 0 });
      const first = items[0];
      if (!first) throw new Error('Expected a stored failure');
      expect(readAiFailure(runtime.db, first.id, TEST_ENCRYPT_KEY)?.systemPrompt).toContain(
        'Prefer terse Chinese summaries.',
      );
    } finally {
      runtime.close();
    }
  });
});
