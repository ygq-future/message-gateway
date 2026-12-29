import { afterEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { canonicalEventSchema } from '@mg/shared';
import { eq } from 'drizzle-orm';
import { pushOutbox, type MailCollectorDbHandle } from '../../../src/mail/db';
import { createTestApp, createTestRuntime, loginAsAdmin } from '../testing';
import type { MailCollectorRuntime } from '../../../src/mail/runtime';
import {
  isPurgeable,
  isRetryable,
  parseHubRoutes,
  pendingPhase,
  retryModeFor,
} from '../../../src/mail/outbox/status';
import type { DeliverToHub } from '../../../src/mail/outbox/worker';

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
    hubStatusReason?: string | null;
    hubRoutesJson?: string | null;
    hubAttempt?: number | null;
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
      hubStatusReason: options.hubStatusReason ?? null,
      hubRoutesJson: options.hubRoutesJson ?? null,
      hubUpdatedAt: options.hubStatus ? nowIso : null,
      hubAttempt: options.hubAttempt ?? null,
    })
    .run();
  return { id, event };
}

describe('outbox retry eligibility', () => {
  it('separates a queued immediate retry from a settled replay (including legacy rows)', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);

    const pending = insertOutbox(runtime.db, { status: 'pending' });
    const processing = insertOutbox(runtime.db, { status: 'processing' });
    const failed = insertOutbox(runtime.db, { status: 'failed' });
    const partial = insertOutbox(runtime.db, { status: 'delivered', hubStatus: 'partial' });
    const dispatched = insertOutbox(runtime.db, { status: 'delivered', hubStatus: 'dispatched' });
    const awaiting = insertOutbox(runtime.db, { status: 'delivered', hubStatus: 'processing' });
    const legacy = insertOutbox(runtime.db, { status: 'delivered', hubStatus: 'legacy' });
    const missingHub = insertOutbox(runtime.db, { status: 'delivered', hubStatus: null });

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
    expect(retryModeFor(rows.get(missingHub.id)!)).toBe('replay');
    expect(isRetryable(rows.get(pending.id)!)).toBe(true);
    expect(isRetryable(rows.get(processing.id)!)).toBe(false);
    expect(isRetryable(rows.get(missingHub.id)!)).toBe(true);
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

  it('bumps the generation and clears hub outcome on replay', async () => {
    // The Hub stays unreachable so the replay row stays pending instead of racing into a send.
    const deliverToHub: DeliverToHub = () => Promise.reject(new Error('ECONNREFUSED'));
    const runtime = createTestRuntime({ now: () => NOW_MS, deliverToHub });
    runtimes.push(runtime);
    const { id } = insertOutbox(runtime.db, {
      status: 'delivered',
      hubStatus: 'failed',
      hubStatusReason: 'gateway down',
      hubAttempt: 0,
    });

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
      hubAttempt: null,
    });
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
  it('sends the dispatch generation and applies a direct hubOutcome atomically', async () => {
    const generations: number[] = [];
    const deliverToHub: DeliverToHub = (input) => {
      generations.push(input.generation);
      return Promise.resolve({
        ok: true,
        hubOutcome: {
          status: 'dispatched',
          routes: [{ channelAlias: 'alerts', status: 'dispatched', acceptedCount: 1 }],
          processedAt: new Date(NOW_MS).toISOString(),
        },
      });
    };
    const runtime = createTestRuntime({ now: () => NOW_MS, deliverToHub });
    runtimes.push(runtime);
    const { id } = insertOutbox(runtime.db, { status: 'pending', dispatchAttempt: 3 });

    await runtime.outbox.processOnce();

    expect(generations).toEqual([3]);
    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row).toMatchObject({
      status: 'delivered',
      hubStatus: 'dispatched',
      hubAttempt: 3,
      lastStatusCode: null,
    });
  });

  it('clears stale hubStatus when deliverToHub omits hubOutcome instead of leaving prior values', async () => {
    const deliverToHub: DeliverToHub = () => Promise.resolve({ ok: true });
    const runtime = createTestRuntime({ now: () => NOW_MS, deliverToHub });
    runtimes.push(runtime);
    const { id } = insertOutbox(runtime.db, {
      status: 'pending',
      hubStatus: 'legacy',
      hubStatusReason: 'old_reason',
      hubAttempt: 0,
    });

    await runtime.outbox.processOnce();

    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row).toMatchObject({
      status: 'delivered',
      hubStatus: null,
      hubStatusReason: null,
      hubAttempt: null,
      lastStatusCode: null,
    });
  });

  it('clears a previous hub outcome when a retry fails', async () => {
    const deliverToHub: DeliverToHub = () =>
      Promise.resolve({ ok: false, retryable: true, error: 'temporary hub error' });
    const runtime = createTestRuntime({ now: () => NOW_MS, deliverToHub });
    runtimes.push(runtime);
    const { id } = insertOutbox(runtime.db, {
      status: 'pending',
      hubStatus: 'partial',
      hubStatusReason: 'old',
      hubAttempt: 0,
    });

    await runtime.outbox.processOnce();

    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row).toMatchObject({
      status: 'pending',
      hubStatus: null,
      hubStatusReason: null,
      hubAttempt: null,
      lastError: 'temporary hub error',
    });
  });
});

describe('outbox operator actions over HTTP', () => {
  it('replays settled rows, pulls queued rows forward, refuses in-flight rows, and purges safely', async () => {
    // The Hub stays unreachable so a pulled-forward row cannot race into a delivery.
    const deliverToHub: DeliverToHub = () => Promise.reject(new Error('ECONNREFUSED'));
    const runtime = createTestRuntime({ now: () => NOW_MS, deliverToHub });
    runtimes.push(runtime);
    const app = createTestApp(runtime);
    const cookie = await loginAsAdmin(app);

    const partial = insertOutbox(runtime.db, {
      status: 'delivered',
      dispatchAttempt: 2,
      hubStatus: 'partial',
      hubStatusReason: '1 of 2 routes queued; 1 failed',
      hubRoutesJson: JSON.stringify([
        { channelAlias: 'alerts', status: 'failed', acceptedCount: 0, reason: 'boom' },
      ]),
      hubAttempt: 2,
    });
    const queued = insertOutbox(runtime.db, { status: 'pending', attemptCount: 4 });
    const inflight = insertOutbox(runtime.db, { status: 'processing' });
    const failed = insertOutbox(runtime.db, { status: 'failed' });
    runtime.db.db
      .update(pushOutbox)
      .set({ nextAttemptAt: NOW_MS + 900_000 })
      .where(eq(pushOutbox.id, queued.id))
      .run();

    const replayedRes = await app.request(`/api/outbox/${partial.id}/retry`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(replayedRes.status).toBe(200);
    const replayed = (await replayedRes.json()) as { mode: string; entry: Record<string, unknown> };
    expect(replayed.mode).toBe('replay');
    expect(replayed.entry).toMatchObject({
      status: 'pending',
      dispatchAttempt: 3,
      hubStatus: null,
      retryMode: 'immediate',
      pendingPhase: 'first',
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

    const removedList = await app.request('/api/outbox', { headers: { cookie } });
    expect(removedList.status).toBe(404);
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
