import { afterEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { canonicalEventSchema, type MailHubRouteSummary } from '@mg/shared';
import { eq } from 'drizzle-orm';
import { pushOutbox, type MailCollectorDbHandle } from '../db';
import { createTestApp, createTestRuntime, TEST_INTERNAL_TOKEN } from '../testing';
import type { MailCollectorRuntime } from '../runtime';
import {
  applyHubStatus,
  isPurgeable,
  isReplayable,
  markHubProcessing,
  parseHubRoutes,
} from './status';
import type { FetchLike } from './worker';

const NOW_MS = Date.parse('2026-12-15T02:00:00.000Z');
const runtimes: MailCollectorRuntime[] = [];

afterEach(async () => {
  while (runtimes.length > 0) {
    const runtime = runtimes.pop();
    if (runtime) await runtime.close();
  }
});

function buildEvent(idempotencyKey: string) {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: randomUUID(),
    idempotencyKey,
    sourceType: 'email',
    sourceKey: 'mail-collector',
    occurredAt: '2026-12-15T01:59:00.000Z',
    receivedAt: '2026-12-15T02:00:00.000Z',
    sender: { address: 'alerts@example.com' },
    title: 'Outbox event',
    content: 'Body',
    tags: ['email'],
    metadata: { uid: 3 },
  });
}

function insertOutbox(
  db: MailCollectorDbHandle,
  options: {
    status?: 'pending' | 'processing' | 'delivered' | 'failed';
    dispatchAttempt?: number;
    hubStatus?: string | null;
  } = {},
) {
  const event = buildEvent(`mail:${randomUUID()}`);
  const id = randomUUID();
  const nowIso = new Date(NOW_MS).toISOString();
  db.db
    .insert(pushOutbox)
    .values({
      id,
      eventId: event.eventId,
      idempotencyKey: event.idempotencyKey,
      sourceKey: event.sourceKey,
      payloadJson: JSON.stringify(event),
      status: options.status ?? 'pending',
      dispatchAttempt: options.dispatchAttempt ?? 0,
      attemptCount: 0,
      nextAttemptAt: NOW_MS,
      lastError: null,
      lastStatusCode: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      deliveredAt: null,
      hubStatus: options.hubStatus ?? null,
      hubStatusReason: null,
      hubRoutesJson: null,
      hubUpdatedAt: null,
      hubAttempt: null,
    })
    .run();
  return { id, event };
}

function callbackFor(
  event: { eventId: string; idempotencyKey: string },
  overrides: Partial<{
    attempt: number;
    status: 'dispatched' | 'partial' | 'suppressed' | 'deduplicated' | 'unrouted' | 'failed';
    reason: string;
    routes: MailHubRouteSummary[];
  }> = {},
) {
  return {
    schemaVersion: 1 as const,
    eventId: event.eventId,
    idempotencyKey: event.idempotencyKey,
    attempt: overrides.attempt ?? 0,
    status: overrides.status ?? 'dispatched',
    ...(overrides.reason ? { reason: overrides.reason } : {}),
    routes: overrides.routes ?? [],
    processedAt: new Date(NOW_MS).toISOString(),
  };
}

describe('hub status callbacks', () => {
  it('applies a terminal status and keeps it when an older generation arrives late', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const { id, event } = insertOutbox(runtime.db, { status: 'delivered', dispatchAttempt: 1 });
    expect(applyHubStatus(runtime.db, callbackFor(event, { attempt: 0 }), NOW_MS)).toBe('stale');

    expect(applyHubStatus(runtime.db, callbackFor(event, { attempt: 1 }), NOW_MS)).toBe('applied');
    let row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row).toMatchObject({ hubStatus: 'dispatched', hubAttempt: 1 });

    // A callback for the superseded generation must not overwrite the newer attempt.
    expect(
      applyHubStatus(runtime.db, callbackFor(event, { attempt: 0, status: 'failed' }), NOW_MS),
    ).toBe('stale');
    row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row).toMatchObject({ hubStatus: 'dispatched', hubAttempt: 1 });
  });

  it('treats a replayed callback as a duplicate instead of a second change', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const { id, event } = insertOutbox(runtime.db, { status: 'delivered' });

    const callback = callbackFor(event, { status: 'partial', reason: 'one route failed' });
    expect(applyHubStatus(runtime.db, callback, NOW_MS)).toBe('applied');
    expect(applyHubStatus(runtime.db, callback, NOW_MS + 1000)).toBe('duplicate');
    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row).toMatchObject({
      hubStatus: 'partial',
      hubStatusReason: 'one route failed',
      hubUpdatedAt: new Date(NOW_MS).toISOString(),
    });
  });

  it('answers unknown for a purged row so the Hub stops retrying', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const app = createTestApp(runtime);

    const res = await app.request('/internal/v1/event-status', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(callbackFor({ eventId: 'gone', idempotencyKey: 'gone' })),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, outcome: 'unknown' });
  });

  it('rejects a malformed callback so the Hub records a protocol error', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const app = createTestApp(runtime);

    const res = await app.request('/internal/v1/event-status', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ eventId: 'only-id' }),
    });
    expect(res.status).toBe(400);
  });

  it('keeps a terminal status when the ACK is processed after an early callback', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const { id, event } = insertOutbox(runtime.db, { status: 'processing', dispatchAttempt: 0 });

    // Fast Hub: the callback lands before Mail finishes handling the ingest response.
    expect(applyHubStatus(runtime.db, callbackFor(event), NOW_MS)).toBe('applied');
    markHubProcessing(runtime.db, id, 0, NOW_MS + 1);

    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row).toMatchObject({ hubStatus: 'dispatched', hubAttempt: 0 });
  });
});

describe('outbox replay eligibility', () => {
  it('offers replay for transport failures and for failed or partial Hub outcomes only', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);

    const failed = insertOutbox(runtime.db, { status: 'failed' });
    const partial = insertOutbox(runtime.db, { status: 'delivered', hubStatus: 'partial' });
    const dispatched = insertOutbox(runtime.db, { status: 'delivered', hubStatus: 'dispatched' });
    const awaiting = insertOutbox(runtime.db, { status: 'delivered', hubStatus: 'processing' });
    const legacy = insertOutbox(runtime.db, { status: 'delivered', hubStatus: 'legacy' });

    const rows = new Map(
      runtime.db.db
        .select()
        .from(pushOutbox)
        .all()
        .map((row) => [row.id, row]),
    );
    expect(isReplayable(rows.get(failed.id)!)).toBe(true);
    expect(isReplayable(rows.get(partial.id)!)).toBe(true);
    expect(isReplayable(rows.get(dispatched.id)!)).toBe(false);
    expect(isReplayable(rows.get(awaiting.id)!)).toBe(false);
    expect(isReplayable(rows.get(legacy.id)!)).toBe(true);
    expect(isPurgeable(rows.get(failed.id)!)).toBe(true);
    expect(isPurgeable(rows.get(dispatched.id)!)).toBe(true);
  });

  it('bumps the generation on replay so a late callback from the old attempt is ignored', async () => {
    // The Hub stays unreachable so the replay row stays pending instead of racing into a send.
    const fetchImpl: FetchLike = () => Promise.reject(new Error('ECONNREFUSED'));
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl,
      hubBaseUrl: 'http://hub.test:3001',
    });
    runtimes.push(runtime);
    const { id, event } = insertOutbox(runtime.db, { status: 'delivered', hubStatus: 'failed' });
    applyHubStatus(
      runtime.db,
      callbackFor(event, { status: 'failed', reason: 'gateway down' }),
      NOW_MS,
    );

    const outcome = runtime.outbox.redriveJob(id);
    expect(outcome.ok).toBe(true);
    await runtime.outbox.stop();
    const replayed = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(replayed).toMatchObject({
      dispatchAttempt: 1,
      hubStatus: null,
      hubStatusReason: null,
      hubRoutesJson: null,
    });

    // The stale callback for generation 0 can no longer land on the replayed row.
    expect(applyHubStatus(runtime.db, callbackFor(event, { status: 'failed' }), NOW_MS)).toBe(
      'stale',
    );
  });

  it('reports skipped selections instead of redriving ineligible rows', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const failed = insertOutbox(runtime.db, { status: 'failed' });
    const delivered = insertOutbox(runtime.db, { status: 'delivered', hubStatus: 'dispatched' });
    const pending = insertOutbox(runtime.db, { status: 'pending' });

    const result = runtime.outbox.redriveBatch({ ids: [failed.id, delivered.id, pending.id] });
    expect(result.redrivenCount).toBe(1);
    expect(result.ids).toEqual([failed.id]);
    expect(result.skippedIds.sort()).toEqual([delivered.id, pending.id].sort());
  });
});

describe('outbox hub acknowledgement', () => {
  it('sends the reserved generation and records that a callback is pending', async () => {
    const requests: Array<{ headers: Record<string, string>; body: string }> = [];
    const fetchImpl: FetchLike = (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = typeof init?.body === 'string' ? init.body : '';
      requests.push({ headers, body });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            eventId: 'evt-1',
            idempotencyKey: 'mail:1',
            status: 'accepted',
            callbackPending: true,
          }),
          { status: 202, headers: { 'content-type': 'application/json' } },
        ),
      );
    };
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl,
      hubBaseUrl: 'http://hub.test:3001',
    });
    runtimes.push(runtime);
    const { id } = insertOutbox(runtime.db, { status: 'pending', dispatchAttempt: 3 });

    await runtime.outbox.processOnce();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers['x-mg-dispatch-generation']).toBe('3');
    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row).toMatchObject({
      status: 'delivered',
      hubStatus: 'processing',
      hubAttempt: 3,
    });
  });

  it('records a legacy acknowledgement when the Hub does not promise a callback', async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            eventId: 'evt-1',
            idempotencyKey: 'mail:1',
            status: 'accepted',
          }),
          { status: 202, headers: { 'content-type': 'application/json' } },
        ),
      );
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl,
      hubBaseUrl: 'http://hub.test:3001',
    });
    runtimes.push(runtime);
    const { id } = insertOutbox(runtime.db, { status: 'pending' });

    await runtime.outbox.processOnce();

    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row).toMatchObject({ status: 'delivered', hubStatus: 'legacy' });
  });

  it('exposes replay eligibility and the Hub outcome through the admin outbox API', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const app = createTestApp(runtime);
    const { id, event } = insertOutbox(runtime.db, { status: 'delivered', dispatchAttempt: 2 });
    applyHubStatus(
      runtime.db,
      callbackFor(event, {
        attempt: 2,
        status: 'partial',
        reason: '1 of 2 routes queued; 1 failed',
        routes: [{ channelAlias: 'alerts', status: 'failed', acceptedCount: 0, reason: 'boom' }],
      }),
      NOW_MS,
    );

    const login = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'password' }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const list = await app.request('/api/outbox', { headers: { cookie } });
    expect(list.status).toBe(200);
    const payload = (await list.json()) as {
      entries: Array<Record<string, unknown>>;
    };
    expect(payload.entries[0]).toMatchObject({
      id,
      status: 'delivered',
      hubStatus: 'partial',
      hubStatusReason: '1 of 2 routes queued; 1 failed',
      hubAttempt: 2,
      replayable: true,
      purgeable: true,
    });
    expect(payload.entries[0]?.hubRoutes).toEqual([
      { channelAlias: 'alerts', status: 'failed', acceptedCount: 0, reason: 'boom' },
    ]);

    const replay = await app.request(`/api/outbox/${id}/replay`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(replay.status).toBe(200);
    const replayed = (await replay.json()) as { entry: Record<string, unknown> };
    expect(replayed.entry).toMatchObject({
      status: 'pending',
      dispatchAttempt: 3,
      hubStatus: null,
    });
  });
});

describe('hub route summaries', () => {
  it('drops malformed stored summaries instead of throwing', () => {
    expect(parseHubRoutes(null)).toEqual([]);
    expect(parseHubRoutes('not json')).toEqual([]);
    expect(parseHubRoutes('{"a":1}')).toEqual([]);
    expect(parseHubRoutes('[{"channelAlias":"alerts","status":"failed"}]')).toEqual([
      { channelAlias: 'alerts', status: 'failed', acceptedCount: 0 },
    ]);
  });
});
