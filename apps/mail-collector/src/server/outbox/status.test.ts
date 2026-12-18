import { afterEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { canonicalEventSchema, type MailHubRouteSummary } from '@mg/shared';
import { eq } from 'drizzle-orm';
import { pushOutbox, type MailCollectorDbHandle } from '../db';
import { createTestApp, createTestRuntime, loginAsAdmin } from '../testing';
import type { MailCollectorRuntime } from '../runtime';
import { applyMailEventStatus } from '../routes/internal';
import {
  applyHubStatus,
  isPurgeable,
  isRetryable,
  markHubProcessing,
  parseHubRoutes,
  pendingPhase,
  retryModeFor,
} from './status';
import type { DeliverToHub } from './worker';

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
    attemptCount?: number;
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
      attemptCount: options.attemptCount ?? 0,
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

  it('answers unknown for a purged row so the Hub stops retrying', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);

    const outcome = applyMailEventStatus(
      runtime,
      callbackFor({ eventId: 'gone', idempotencyKey: 'gone' }),
    );
    expect(outcome).toEqual({ ok: true, outcome: 'unknown' });
  });

  it('answers unknown when the callback idempotency key does not match the stored row', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const { id, event } = insertOutbox(runtime.db, { status: 'delivered', dispatchAttempt: 0 });

    const outcome = applyMailEventStatus(
      runtime,
      callbackFor({ eventId: event.eventId, idempotencyKey: 'other-key' }),
    );
    expect(outcome).toEqual({ ok: true, outcome: 'unknown' });
    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row).toMatchObject({ hubStatus: null, hubAttempt: null });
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

describe('outbox retry eligibility', () => {
  it('separates a queued immediate retry from a settled replay', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);

    const pending = insertOutbox(runtime.db, { status: 'pending' });
    const processing = insertOutbox(runtime.db, { status: 'processing' });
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
    expect(retryModeFor(rows.get(pending.id)!)).toBe('immediate');
    expect(retryModeFor(rows.get(processing.id)!)).toBeNull();
    expect(retryModeFor(rows.get(failed.id)!)).toBe('replay');
    expect(retryModeFor(rows.get(partial.id)!)).toBe('replay');
    expect(retryModeFor(rows.get(dispatched.id)!)).toBeNull();
    expect(retryModeFor(rows.get(awaiting.id)!)).toBeNull();
    expect(retryModeFor(rows.get(legacy.id)!)).toBe('replay');
    expect(isRetryable(rows.get(pending.id)!)).toBe(true);
    expect(isRetryable(rows.get(processing.id)!)).toBe(false);
  });

  it('offers deletion for every status except the in-flight one', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const pending = insertOutbox(runtime.db, { status: 'pending' });
    const processing = insertOutbox(runtime.db, { status: 'processing' });
    const failed = insertOutbox(runtime.db, { status: 'failed' });
    const delivered = insertOutbox(runtime.db, { status: 'delivered', hubStatus: 'dispatched' });

    const rows = new Map(
      runtime.db.db
        .select()
        .from(pushOutbox)
        .all()
        .map((row) => [row.id, row]),
    );
    expect(isPurgeable(rows.get(pending.id)!)).toBe(true);
    expect(isPurgeable(rows.get(processing.id)!)).toBe(false);
    expect(isPurgeable(rows.get(failed.id)!)).toBe(true);
    expect(isPurgeable(rows.get(delivered.id)!)).toBe(true);
  });

  it('distinguishes a first-time queued row from one waiting out a backoff', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const first = insertOutbox(runtime.db, { status: 'pending' });
    const waiting = insertOutbox(runtime.db, { status: 'pending', attemptCount: 3 });
    const failed = insertOutbox(runtime.db, { status: 'failed' });

    const rows = new Map(
      runtime.db.db
        .select()
        .from(pushOutbox)
        .all()
        .map((row) => [row.id, row]),
    );
    expect(pendingPhase(rows.get(first.id)!)).toBe('first');
    expect(pendingPhase(rows.get(waiting.id)!)).toBe('retry');
    expect(pendingPhase(rows.get(failed.id)!)).toBeNull();
  });

  it('bumps the generation on replay so a late callback from the old attempt is ignored', async () => {
    // The Hub stays unreachable so the replay row stays pending instead of racing into a send.
    const deliverToHub: DeliverToHub = () => Promise.reject(new Error('ECONNREFUSED'));
    const runtime = createTestRuntime({ now: () => NOW_MS, deliverToHub });
    runtimes.push(runtime);
    const { id, event } = insertOutbox(runtime.db, { status: 'delivered', hubStatus: 'failed' });
    applyHubStatus(
      runtime.db,
      callbackFor(event, { status: 'failed', reason: 'gateway down' }),
      NOW_MS,
    );

    const outcome = runtime.outbox.retryJob(id);
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.mode).toBe('replay');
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

  it('pulls a queued row forward without touching its generation or idempotency key', async () => {
    const deliverToHub: DeliverToHub = () => Promise.reject(new Error('ECONNREFUSED'));
    const runtime = createTestRuntime({ now: () => NOW_MS, deliverToHub });
    runtimes.push(runtime);
    const { id } = insertOutbox(runtime.db, { status: 'pending', attemptCount: 2 });
    runtime.db.db
      .update(pushOutbox)
      .set({ nextAttemptAt: NOW_MS + 900_000 })
      .where(eq(pushOutbox.id, id))
      .run();

    const outcome = runtime.outbox.retryJob(id);
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.mode).toBe('immediate');
    await runtime.outbox.stop();
    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row).toMatchObject({
      status: 'pending',
      dispatchAttempt: 0,
      attemptCount: 2,
      nextAttemptAt: NOW_MS,
    });
  });

  it('refuses an in-flight row and reports skipped selections instead of retrying them', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const failed = insertOutbox(runtime.db, { status: 'failed' });
    const delivered = insertOutbox(runtime.db, { status: 'delivered', hubStatus: 'dispatched' });
    const processing = insertOutbox(runtime.db, { status: 'processing' });
    const pending = insertOutbox(runtime.db, { status: 'pending' });

    expect(runtime.outbox.retryJob(processing.id)).toEqual({
      ok: false,
      reason: 'invalid_status',
      currentStatus: 'processing',
    });

    const result = runtime.outbox.retryBatch({
      ids: [failed.id, delivered.id, processing.id, pending.id],
    });
    expect(result.retriedCount).toBe(2);
    expect(result.replayIds).toEqual([failed.id]);
    expect(result.immediateIds).toEqual([pending.id]);
    expect(result.skippedIds.sort()).toEqual([delivered.id, processing.id].sort());
  });

  it('preserves pending mail during general cleanup and empty selections', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const pending = insertOutbox(runtime.db, { status: 'pending' });
    const failed = insertOutbox(runtime.db, { status: 'failed' });
    expect(runtime.outbox.purge({ ids: [] }).purgedCount).toBe(0);
    expect(runtime.outbox.purge().ids).toEqual([failed.id]);
    expect(
      runtime.db.db
        .select()
        .from(pushOutbox)
        .all()
        .map((row) => row.id),
    ).toEqual([pending.id]);
  });

  it('deletes queued and settled rows but keeps the in-flight one', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const pending = insertOutbox(runtime.db, { status: 'pending' });
    const failed = insertOutbox(runtime.db, { status: 'failed' });
    const delivered = insertOutbox(runtime.db, { status: 'delivered', hubStatus: 'dispatched' });
    const processing = insertOutbox(runtime.db, { status: 'processing' });

    const result = runtime.outbox.purge({
      ids: [pending.id, failed.id, delivered.id, processing.id],
    });
    expect(result.purgedCount).toBe(3);
    expect(result.skippedIds).toEqual([processing.id]);
    const remaining = runtime.db.db.select().from(pushOutbox).all();
    expect(remaining.map((row) => row.id)).toEqual([processing.id]);
  });
});

describe('outbox hub acknowledgement', () => {
  it('sends the reserved generation and records that a callback is pending', async () => {
    const deliveries: Array<{ headers: Record<string, string>; generation: number }> = [];
    const deliverToHub: DeliverToHub = (input) => {
      deliveries.push({ headers: input.headers, generation: input.generation });
      return Promise.resolve({
        status: 202,
        body: {
          ok: true,
          eventId: 'evt-1',
          idempotencyKey: 'mail:1',
          status: 'accepted',
          callbackPending: true,
        },
      });
    };
    const runtime = createTestRuntime({ now: () => NOW_MS, deliverToHub });
    runtimes.push(runtime);
    const { id } = insertOutbox(runtime.db, { status: 'pending', dispatchAttempt: 3 });

    await runtime.outbox.processOnce();

    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.generation).toBe(3);
    expect(deliveries[0]?.headers['x-mg-dispatch-generation']).toBe('3');
    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row).toMatchObject({
      status: 'delivered',
      hubStatus: 'processing',
      hubAttempt: 3,
    });
  });

  it('records a legacy acknowledgement when the Hub does not promise a callback', async () => {
    const deliverToHub: DeliverToHub = () =>
      Promise.resolve({
        status: 202,
        body: {
          ok: true,
          eventId: 'evt-1',
          idempotencyKey: 'mail:1',
          status: 'accepted',
        },
      });
    const runtime = createTestRuntime({ now: () => NOW_MS, deliverToHub });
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

    const cookie = await loginAsAdmin(app);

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
      retryable: true,
      retryMode: 'replay',
      pendingPhase: null,
      purgeable: true,
    });
    expect(payload.entries[0]?.hubRoutes).toEqual([
      { channelAlias: 'alerts', status: 'failed', acceptedCount: 0, reason: 'boom' },
    ]);

    const retry = await app.request(`/api/outbox/${id}/retry`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(retry.status).toBe(200);
    const retried = (await retry.json()) as { mode: string; entry: Record<string, unknown> };
    expect(retried.mode).toBe('replay');
    expect(retried.entry).toMatchObject({
      status: 'pending',
      dispatchAttempt: 3,
      hubStatus: null,
      retryMode: 'immediate',
      pendingPhase: 'first',
    });
  });
});

describe('outbox operator actions over HTTP', () => {
  it('retries a queued row immediately, refuses the in-flight row and deletes only settled rows', async () => {
    // The Hub stays unreachable so a pulled-forward row cannot race into a delivery.
    const deliverToHub: DeliverToHub = () => Promise.reject(new Error('ECONNREFUSED'));
    const runtime = createTestRuntime({ now: () => NOW_MS, deliverToHub });
    runtimes.push(runtime);
    const app = createTestApp(runtime);
    const cookie = await loginAsAdmin(app);

    const queued = insertOutbox(runtime.db, { status: 'pending', attemptCount: 4 });
    const inflight = insertOutbox(runtime.db, { status: 'processing' });
    const failed = insertOutbox(runtime.db, { status: 'failed' });
    runtime.db.db
      .update(pushOutbox)
      .set({ nextAttemptAt: NOW_MS + 900_000 })
      .where(eq(pushOutbox.id, queued.id))
      .run();

    const list = await app.request('/api/outbox', { headers: { cookie } });
    const listed = (await list.json()) as { entries: Array<Record<string, unknown>> };
    const byId = new Map(listed.entries.map((entry) => [entry.id as string, entry]));
    expect(byId.get(queued.id)).toMatchObject({
      status: 'pending',
      retryable: true,
      retryMode: 'immediate',
      pendingPhase: 'retry',
      maxAttemptCount: runtime.outbox.maxAttemptCount,
      purgeable: true,
    });
    expect(byId.get(inflight.id)).toMatchObject({
      retryable: false,
      retryMode: null,
      pendingPhase: null,
      purgeable: false,
    });

    const pulled = await app.request(`/api/outbox/${queued.id}/retry`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(pulled.status).toBe(200);
    const pulledBody = (await pulled.json()) as { mode: string; entry: Record<string, unknown> };
    expect(pulledBody.mode).toBe('immediate');
    expect(pulledBody.entry).toMatchObject({
      status: 'pending',
      dispatchAttempt: 0,
      attemptCount: 4,
      nextAttemptAt: NOW_MS,
      pendingPhase: 'retry',
    });

    const refused = await app.request(`/api/outbox/${inflight.id}/retry`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ currentStatus: 'processing' });

    for (const action of ['retry', 'purge']) {
      const unfiltered = await app.request(`/api/outbox/${action}`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: '{}',
      });
      expect(unfiltered.status).toBe(400);
    }

    const empty = await app.request('/api/outbox/purge', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [] }),
    });
    expect(empty.status).toBe(400);

    const purge = await app.request('/api/outbox/purge', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [queued.id, inflight.id, failed.id] }),
    });
    expect(purge.status).toBe(200);
    const purged = (await purge.json()) as {
      ok: boolean;
      purgedCount: number;
      ids: string[];
      skippedIds: string[];
    };
    expect(purged.ok).toBe(true);
    expect(purged.purgedCount).toBe(2);
    expect(purged.ids.sort()).toEqual([queued.id, failed.id].sort());
    expect(purged.skippedIds).toEqual([inflight.id]);

    const after = await app.request('/api/outbox', { headers: { cookie } });
    const remaining = (await after.json()) as { entries: Array<{ id: string }> };
    expect(remaining.entries.map((entry) => entry.id)).toEqual([inflight.id]);
  });
});

describe('outbox list pagination', () => {
  it('returns bounded pages with stable ordering and filtered totals', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const app = createTestApp(runtime);
    const cookie = await loginAsAdmin(app);

    const pendingA = insertOutbox(runtime.db, { status: 'pending' });
    const pendingB = insertOutbox(runtime.db, { status: 'pending' });
    const delivered = insertOutbox(runtime.db, { status: 'delivered' });

    const firstRes = await app.request('/api/outbox?limit=2&offset=0', {
      headers: { cookie },
    });
    expect(firstRes.status).toBe(200);
    const first = (await firstRes.json()) as {
      entries: Array<{ id: string }>;
      total: number;
      limit: number;
      offset: number;
    };
    expect(first.total).toBe(3);
    expect(first.limit).toBe(2);
    expect(first.offset).toBe(0);
    expect(first.entries).toHaveLength(2);

    const secondRes = await app.request('/api/outbox?limit=2&offset=2', {
      headers: { cookie },
    });
    const second = (await secondRes.json()) as {
      entries: Array<{ id: string }>;
      total: number;
      offset: number;
    };
    expect(second.total).toBe(3);
    expect(second.offset).toBe(2);
    expect(second.entries).toHaveLength(1);
    expect(second.entries[0]?.id).not.toBe(first.entries[0]?.id);
    expect(second.entries[0]?.id).not.toBe(first.entries[1]?.id);

    const filteredRes = await app.request('/api/outbox?status=pending&limit=1&offset=1', {
      headers: { cookie },
    });
    const filtered = (await filteredRes.json()) as {
      entries: Array<{ id: string; status: string }>;
      total: number;
      offset: number;
    };
    expect(filtered.total).toBe(2);
    expect(filtered.offset).toBe(1);
    expect(filtered.entries).toHaveLength(1);
    expect(filtered.entries[0]?.status).toBe('pending');
    const filteredId = filtered.entries[0]?.id;
    expect(filteredId === pendingA.id || filteredId === pendingB.id).toBe(true);

    const beyondRes = await app.request('/api/outbox?limit=2&offset=10', {
      headers: { cookie },
    });
    const beyond = (await beyondRes.json()) as { entries: unknown[]; total: number };
    expect(beyond.entries).toHaveLength(0);
    expect(beyond.total).toBe(3);
    expect(delivered.id).not.toBe(filtered.entries[0]?.id);

    const boundedRes = await app.request('/api/outbox?offset=-1', { headers: { cookie } });
    expect(boundedRes.status).toBe(400);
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
