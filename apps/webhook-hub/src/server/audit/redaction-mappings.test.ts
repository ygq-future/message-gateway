import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import { createAiProvider, setAiMasterSwitch } from '../ai/providers';
import { runAiPipeline } from '../ai/pipeline';
import type { AiModule, AiPatch, FetchLike } from '../ai/types';
import {
  buildRedactionComparison,
  clearRedactionMappings,
  countRedactionMappings,
  getRedactionMappingRetentionDays,
  listRedactionMappings,
  pruneRedactionMappings,
  revealRedactionMapping,
  setRedactionMappingRetentionDays,
} from './redaction-mappings';
import { runAuditRetentionPass } from './retention';
import type { EventAuditRecord } from './types';
import { createRoutingRule } from '../routing/store';
import { routingRuleInputSchema } from '../routing/types';
import {
  adminCookieHeader,
  createTestAdminApp,
  createTestRuntime,
  TEST_ENCRYPT_KEY,
} from '../testing';

const NOW_MS = 1_700_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const OTP = '482913';
const EMAIL = 'alerts@example.com';

function adminHeaders(): Record<string, string> {
  return { 'content-type': 'application/json', cookie: adminCookieHeader(NOW_MS) };
}

function makeEvent(overrides: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-history-1',
    idempotencyKey: 'idem-history-1',
    sourceType: 'email',
    sourceKey: 'inbox',
    occurredAt: '2026-12-11T01:00:00.000Z',
    receivedAt: '2026-12-11T01:00:01.000Z',
    sender: { name: 'Example Bank', address: EMAIL },
    title: 'Login alert',
    content: `验证码 ${OTP}，5 分钟内有效。`,
    tags: [],
    metadata: {},
    ...overrides,
  });
}

/** Echoes the placeholder-safe content back, so restoration status is observable per field. */
function echoModule(override?: Partial<AiPatch>): AiModule {
  return {
    id: 'echo',
    run(aiSafeEvent): Promise<AiPatch> {
      return Promise.resolve({
        shouldNotify: true,
        urgency: 'normal',
        category: 'test',
        title: aiSafeEvent.title,
        summary: aiSafeEvent.content,
        keyPoints: [aiSafeEvent.content],
        actions: [aiSafeEvent.sender.address ?? ''],
        reason: 'echo',
        tags: [],
        ...override,
      });
    },
  };
}

function seedProvider(runtime: ReturnType<typeof createTestRuntime>): void {
  createAiProvider(
    runtime.db,
    {
      name: 'Mock provider',
      baseUrl: 'https://ai.test/v1',
      model: 'mock-1',
      apiKey: 'provider-secret',
      timeoutMs: 2000,
      priority: 10,
      enabled: true,
    },
    TEST_ENCRYPT_KEY,
    NOW_MS,
  );
  setAiMasterSwitch(runtime.db, true, NOW_MS);
}

describe('redaction mapping history', () => {
  it('stores encrypted, event-scoped mappings with placeholder-only context before the AI call', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedProvider(runtime);
      const result = await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        now: () => NOW_MS,
        module: echoModule({ actions: [] }),
      });
      expect(result.status).toBe('ok');

      const { items, total } = listRedactionMappings(runtime.db, { limit: 50, offset: 0 });
      expect(total).toBe(items.length);
      expect(total).toBe(2);

      const otp = items.find((item) => item.placeholderType === 'OTP');
      expect(otp?.field).toBe('content');
      expect(otp?.eventId).toBe('evt-history-1');
      expect(otp?.sourceKey).toBe('inbox');
      expect(otp?.restorationStatus).toBe('restored');
      expect(otp?.ruleKey).toBe('cn-otp-context');
      expect(otp?.context).toContain('验证码');
      expect(otp?.context).not.toContain(OTP);

      const email = items.find((item) => item.field === 'sender.address');
      expect(email?.placeholderType).toBe('EMAIL');
      expect(email?.restorationStatus).toBe('not_applied');
      expect(email?.ruleKey).toBe('email-address');
      expect(email?.context).not.toContain(EMAIL);

      // The stored ciphertext never contains the raw value, and the row is bound to its own id.
      const raw = runtime.db.client
        .query<{ value_enc: string }, []>('SELECT value_enc FROM redaction_mappings')
        .all();
      expect(raw.every((row) => !row.value_enc.includes(OTP))).toBe(true);

      const revealed = revealRedactionMapping(runtime.db, otp!.id, TEST_ENCRYPT_KEY);
      expect(revealed?.value).toBe(OTP);
      expect(revealed?.mapping.placeholder).toBe(otp!.placeholder);

      // A different master key must not decrypt the row.
      expect(() => revealRedactionMapping(runtime.db, otp!.id, 'f'.repeat(64))).toThrow();
    } finally {
      runtime.close();
    }
  });

  it('restores title, key points and actions in addition to summary, reason and tags', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedProvider(runtime);
      const result = await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        now: () => NOW_MS,
        module: echoModule(),
      });

      expect(result.status).toBe('ok');
      const patch = result.patch;
      if (!patch) throw new Error('Expected a restored patch');
      expect(patch.title).toBe('Login alert');
      expect(patch.summary).toContain(OTP);
      expect(patch.keyPoints[0]).toContain(OTP);
      expect(patch.actions[0]).toBe(EMAIL);
      for (const value of [patch.title, patch.summary, ...patch.keyPoints, ...patch.actions]) {
        expect(value).not.toContain('{{');
      }
      // The pre-restoration copy stays placeholder-safe for the audit row.
      expect(result.rawPatch?.keyPoints[0]).toContain('{{OTP_');
    } finally {
      runtime.close();
    }
  });

  it('keeps the encrypted mapping even when the provider fails, and leaves it pending', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedProvider(runtime);
      const failing: FetchLike = () => Promise.resolve(new Response('boom', { status: 500 }));
      const result = await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        fetchImpl: failing,
        now: () => NOW_MS,
      });
      expect(result.status).toBe('http_error');
      expect(result.patch).toBeUndefined();

      const { items } = listRedactionMappings(runtime.db, { limit: 50, offset: 0 });
      expect(items.length).toBeGreaterThan(0);
      expect(items.every((item) => item.restorationStatus === 'not_applied')).toBe(true);
      const otp = items.find((item) => item.placeholderType === 'OTP');
      expect(revealRedactionMapping(runtime.db, otp!.id, TEST_ENCRYPT_KEY)?.value).toBe(OTP);
    } finally {
      runtime.close();
    }
  });

  it('marks mappings as damaged when the AI rewrites a placeholder', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedProvider(runtime);
      const result = await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        now: () => NOW_MS,
        module: echoModule({ summary: '已泄露 {{OTP_broken}}' }),
      });
      expect(result.status).toBe('corrupted_placeholder');
      expect(result.patch).toBeUndefined();

      const { items } = listRedactionMappings(runtime.db, { limit: 50, offset: 0 });
      expect(items.length).toBeGreaterThan(0);
      expect(items.every((item) => item.restorationStatus === 'corrupted')).toBe(true);
    } finally {
      runtime.close();
    }
  });

  it('writes nothing when retention is off and purges rows once their window closes', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedProvider(runtime);
      setRedactionMappingRetentionDays(runtime.db, 0, NOW_MS);
      expect(getRedactionMappingRetentionDays(runtime.db)).toBe(0);

      await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        now: () => NOW_MS,
        module: echoModule(),
      });
      expect(countRedactionMappings(runtime.db)).toBe(0);

      setRedactionMappingRetentionDays(runtime.db, 7, NOW_MS);
      await runAiPipeline(runtime.db, {
        event: makeEvent({ eventId: 'evt-history-2', idempotencyKey: 'idem-history-2' }),
        encryptKey: TEST_ENCRYPT_KEY,
        now: () => NOW_MS,
        module: echoModule(),
      });
      const stored = countRedactionMappings(runtime.db);
      expect(stored).toBeGreaterThan(0);

      expect(pruneRedactionMappings(runtime.db, NOW_MS + 6 * DAY_MS)).toBe(0);
      const pass = runAuditRetentionPass(runtime.db, NOW_MS + 8 * DAY_MS);
      expect(pass.mappingsDeleted).toBe(stored);
      expect(countRedactionMappings(runtime.db)).toBe(0);

      // Turning retention off wipes what is already stored instead of waiting for expiry.
      setRedactionMappingRetentionDays(runtime.db, 7, NOW_MS);
      await runAiPipeline(runtime.db, {
        event: makeEvent({ eventId: 'evt-history-3', idempotencyKey: 'idem-history-3' }),
        encryptKey: TEST_ENCRYPT_KEY,
        now: () => NOW_MS,
        module: echoModule(),
      });
      expect(countRedactionMappings(runtime.db)).toBeGreaterThan(0);
      setRedactionMappingRetentionDays(runtime.db, 0, NOW_MS);
      expect(countRedactionMappings(runtime.db)).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('links mappings to the audit record of the same event', async () => {
    const harness: FetchLike = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            dispatchId: 'd',
            channelAlias: 'alerts',
            acceptedCount: 1,
            deduplicatedCount: 0,
            deliveries: [],
          }),
          { status: 202, headers: { 'content-type': 'application/json' } },
        ),
      );
    const aiFetch: FetchLike = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    shouldNotify: true,
                    summary: '登录验证码',
                    tags: [],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl: (input, init) => {
        const url = input instanceof Request ? input.url : input.toString();
        return url.includes('ai.test') ? aiFetch(input, init) : harness(input, init);
      },
    });
    try {
      seedProvider(runtime);
      createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({ name: 'Alerts', targetChannelAlias: 'alerts' }),
        NOW_MS,
      );
      const result = await runtime.processEvent(makeEvent(), {
        origin: 'internal',
        sourceKey: 'inbox',
        receivedAt: '2026-12-11T01:00:01.000Z',
      });

      const { items } = listRedactionMappings(runtime.db, {
        eventId: 'evt-history-1',
        limit: 50,
        offset: 0,
      });
      expect(items.length).toBeGreaterThan(0);
      expect(items.every((item) => item.auditId === result.auditId)).toBe(true);

      const byAudit = listRedactionMappings(runtime.db, {
        auditId: result.auditId,
        limit: 50,
        offset: 0,
      });
      expect(byAudit.total).toBe(items.length);
    } finally {
      runtime.close();
    }
  });

  it('matches an audit hit by span and rule because placeholders are per-vault', () => {
    const auditHit = {
      field: 'content',
      start: 4,
      end: 10,
      type: 'OTP' as const,
      placeholder: '{{OTP_bbbb2222}}',
      ruleId: 'builtin:cn-otp-context',
      ruleKey: 'cn-otp-context',
    };
    const audit = {
      status: 'dispatched',
      aiStatus: 'ok',
      redaction: { totalHits: 1, byType: { OTP: 1 }, byField: { content: 1 }, hits: [auditHit] },
      ai: {
        status: 'ok',
        policy: 'inherit',
        aiEnabled: true,
        externalRequestMade: true,
        latencyMs: 1,
        fallbackApplied: false,
        output: {
          shouldNotify: true,
          urgency: 'normal',
          category: 'security',
          title: '',
          summary: 'Login requested',
          keyPoints: ['code {{OTP_aaaa1111}}'],
          actions: [],
          reason: '',
          tags: [],
        },
      },
      routing: {
        suppressed: false,
        matchedRules: [],
        routes: [{ ruleId: 'r', ruleName: 'n', channelAlias: 'alerts', status: 'dispatched' }],
      },
    } as unknown as EventAuditRecord;
    const mapping = {
      id: 'map',
      eventId: 'evt',
      auditId: 'audit',
      sourceKey: 'inbox',
      field: 'content',
      placeholder: '{{OTP_aaaa1111}}',
      placeholderType: 'OTP' as const,
      ruleId: 'builtin:cn-otp-context',
      ruleKey: 'cn-otp-context',
      spanStart: 4,
      spanEnd: 10,
      context: '验证码 {{OTP_aaaa1111}}',
      restorationStatus: 'restored' as const,
      createdAt: NOW_MS,
      expiresAt: NOW_MS + DAY_MS,
    };

    const safe = buildRedactionComparison(mapping, audit);
    expect(safe.matchedBy).toBe('span');
    expect(safe.auditPlaceholder).toBe('{{OTP_bbbb2222}}');
    expect(safe.rawOutput).toBe('code {{OTP_aaaa1111}}');
    expect(safe.restoredOutput).toBeNull();
    expect(safe.outboundStatus).toBe('dispatched');

    // Only an explicit reveal produces plaintext, and only for this hit.
    const revealed = buildRedactionComparison(mapping, audit, OTP);
    expect(revealed.restoredOutput).toContain(OTP);
    expect(revealed.rawOutput).not.toContain(OTP);
  });

  it('searches, filters and reveals through the authenticated admin API', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedProvider(runtime);
      await runAiPipeline(runtime.db, {
        event: makeEvent(),
        encryptKey: TEST_ENCRYPT_KEY,
        now: () => NOW_MS,
        module: echoModule(),
      });
      const app = createTestAdminApp(runtime);

      const listed = await app.request('/api/redaction/mappings?query=evt-history-1', {
        headers: adminHeaders(),
      });
      expect(listed.status).toBe(200);
      const listedBody = (await listed.json()) as {
        items: { id: string; placeholder: string; restorationStatus: string }[];
        total: number;
      };
      expect(listedBody.items.length).toBeGreaterThan(0);
      expect(listedBody.items.every((item) => item.restorationStatus === 'restored')).toBe(true);

      const filtered = await app.request('/api/redaction/mappings?restorationStatus=corrupted', {
        headers: adminHeaders(),
      });
      expect(((await filtered.json()) as { total: number }).total).toBe(0);

      // Wildcards are literal, so `%` cannot widen a query into every row.
      const wildcard = await app.request('/api/redaction/mappings?query=%25', {
        headers: adminHeaders(),
      });
      expect(((await wildcard.json()) as { total: number }).total).toBe(0);

      // A raw secret is never searchable: only placeholder-safe text is persisted.
      const secretSearch = await app.request(
        `/api/redaction/mappings?query=${encodeURIComponent(OTP)}`,
        { headers: adminHeaders() },
      );
      expect(((await secretSearch.json()) as { total: number }).total).toBe(0);

      const target = listedBody.items[0]!;
      const itemsBefore = countRedactionMappings(runtime.db);
      const revealed = await app.request(
        `/api/redaction/mappings/${encodeURIComponent(target.id)}/reveal`,
        { headers: adminHeaders() },
      );
      expect(revealed.status).toBe(200);
      const revealBody = (await revealed.json()) as { value: string };
      expect(revealBody.value.length).toBeGreaterThan(0);

      const unauthenticated = await app.request('/api/redaction/mappings');
      expect(unauthenticated.status).toBe(401);

      // Single delete removes exactly one row.
      const single = await app.request(`/api/redaction/mappings/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
        headers: adminHeaders(),
      });
      expect(single.status).toBe(200);
      expect(countRedactionMappings(runtime.db)).toBe(itemsBefore - 1);

      // Batch delete by ids and by filter both report real row counts.
      const remaining = listRedactionMappings(runtime.db, { limit: 50, offset: 0 }).items;
      const batch = await app.request('/api/redaction/mappings/delete', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ ids: remaining.slice(0, 1).map((item) => item.id) }),
      });
      expect(batch.status).toBe(200);
      expect(((await batch.json()) as { deleted: number }).deleted).toBe(1);

      const byFilter = await app.request('/api/redaction/mappings/delete', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ filter: { eventId: 'evt-history-1' } }),
      });
      expect(byFilter.status).toBe(200);
      expect(countRedactionMappings(runtime.db)).toBe(0);

      const cleared = await app.request('/api/redaction/mappings', {
        method: 'DELETE',
        headers: adminHeaders(),
      });
      expect(cleared.status).toBe(200);
      expect(clearRedactionMappings(runtime.db)).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('rejects unsupported retention windows while accepting the configured presets', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const initial = await app.request('/api/redaction/mappings/settings', {
        headers: adminHeaders(),
      });
      expect(initial.status).toBe(200);
      const initialBody = (await initial.json()) as { retentionDays: number; options: number[] };
      expect(initialBody.retentionDays).toBe(7);
      expect(initialBody.options).toContain(0);

      const updated = await app.request('/api/redaction/mappings/settings', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ retentionDays: 3 }),
      });
      expect(updated.status).toBe(200);
      expect(getRedactionMappingRetentionDays(runtime.db)).toBe(3);

      const rejected = await app.request('/api/redaction/mappings/settings', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ retentionDays: 5 }),
      });
      expect(rejected.status).toBe(400);
      expect(getRedactionMappingRetentionDays(runtime.db)).toBe(3);
    } finally {
      runtime.close();
    }
  });
});
