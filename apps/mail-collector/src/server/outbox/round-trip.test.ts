import { afterEach, describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import { eq } from 'drizzle-orm';
import { pushOutbox } from '../db';
import { createTestApp, createTestRuntime, TEST_INTERNAL_TOKEN } from '../testing';
import type { MailCollectorRuntime } from '../runtime';
import type { FetchLike } from './worker';

const NOW_MS = Date.parse('2026-12-15T02:00:00.000Z');
const runtimes: MailCollectorRuntime[] = [];

afterEach(async () => {
  while (runtimes.length > 0) {
    const runtime = runtimes.pop();
    if (runtime) await runtime.close();
  }
});

function makeEvent(): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-e2e-1',
    idempotencyKey: 'mail:e2e-1',
    sourceType: 'email',
    sourceKey: 'mail-collector',
    occurredAt: '2026-12-15T01:59:00.000Z',
    receivedAt: '2026-12-15T02:00:00.000Z',
    sender: { address: 'alerts@example.com', name: 'Alerts' },
    title: 'Login verification',
    content: 'Your verification code is 654321',
    tags: [],
    metadata: { accountId: 'mailbox-1' },
  });
}

/**
 * End-to-end Mail side: the worker posts to a stand-in Hub, that Hub replies `callbackPending`,
 * then posts a real status callback into the Mail Collector HTTP app. Everything after the
 * transport (ACK parsing, generation bookkeeping, callback apply) runs through production code.
 */
describe('mail ↔ hub async status round trip', () => {
  it('moves the row from accepted to the Hub outcome via the callback route', async () => {
    const event = makeEvent();
    const runtimeRef: { current: MailCollectorRuntime | undefined } = { current: undefined };
    const callbacks: Array<Record<string, unknown>> = [];

    const fetchImpl: FetchLike = async (input, init) => {
      const url = String(input);
      if (!url.endsWith('/internal/v1/events')) {
        return new Response('not found', { status: 404 });
      }
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const generation = Number(headers['x-mg-dispatch-generation'] ?? '0');

      // The Hub answers only after committing the job, and the callback is delivered afterwards.
      const accepted = new Response(
        JSON.stringify({
          ok: true,
          eventId: event.eventId,
          idempotencyKey: event.idempotencyKey,
          status: 'accepted',
          callbackPending: true,
          jobId: 'job-1',
        }),
        { status: 202, headers: { 'content-type': 'application/json' } },
      );

      const callback = {
        schemaVersion: 1,
        eventId: event.eventId,
        idempotencyKey: event.idempotencyKey,
        attempt: generation,
        status: 'dispatched',
        routes: [{ channelAlias: 'alerts', status: 'dispatched', acceptedCount: 1 }],
        processedAt: new Date(NOW_MS).toISOString(),
      };
      callbacks.push(callback);

      const runtime = runtimeRef.current;
      if (!runtime) throw new Error('runtime not ready');
      const app = createTestApp(runtime);
      const callbackResponse = await app.request('/internal/v1/event-status', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TEST_INTERNAL_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(callback),
      });
      expect(callbackResponse.status).toBe(200);
      return accepted;
    };

    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl,
      hubBaseUrl: 'http://hub.test:3001',
    });
    runtimeRef.current = runtime;
    runtimes.push(runtime);

    const nowIso = new Date(NOW_MS).toISOString();
    runtime.db.db
      .insert(pushOutbox)
      .values({
        id: 'outbox-1',
        eventId: event.eventId,
        idempotencyKey: event.idempotencyKey,
        sourceKey: event.sourceKey,
        payloadJson: JSON.stringify(event),
        status: 'pending',
        dispatchAttempt: 0,
        attemptCount: 0,
        nextAttemptAt: NOW_MS,
        lastError: null,
        lastStatusCode: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        deliveredAt: null,
        hubStatus: null,
        hubStatusReason: null,
        hubRoutesJson: null,
        hubUpdatedAt: null,
        hubAttempt: null,
      })
      .run();

    await runtime.outbox.processOnce();

    expect(callbacks).toHaveLength(1);
    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, 'outbox-1')).get();
    expect(row).toMatchObject({
      status: 'delivered',
      hubStatus: 'dispatched',
      hubAttempt: 0,
    });
    expect(row?.hubRoutesJson).toContain('alerts');
  });

  it('keeps a terminal status when a duplicate callback is replayed by the Hub', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const app = createTestApp(runtime);
    const event = makeEvent();
    const nowIso = new Date(NOW_MS).toISOString();
    runtime.db.db
      .insert(pushOutbox)
      .values({
        id: 'outbox-dup',
        eventId: event.eventId,
        idempotencyKey: event.idempotencyKey,
        sourceKey: event.sourceKey,
        payloadJson: JSON.stringify(event),
        status: 'delivered',
        dispatchAttempt: 0,
        attemptCount: 0,
        nextAttemptAt: NOW_MS,
        lastError: null,
        lastStatusCode: 202,
        createdAt: nowIso,
        updatedAt: nowIso,
        deliveredAt: nowIso,
        hubStatus: 'processing',
        hubStatusReason: null,
        hubRoutesJson: null,
        hubUpdatedAt: nowIso,
        hubAttempt: 0,
      })
      .run();

    const callback = {
      schemaVersion: 1,
      eventId: event.eventId,
      idempotencyKey: event.idempotencyKey,
      attempt: 0,
      status: 'partial',
      reason: '1 of 2 routes queued; 1 failed',
      routes: [{ channelAlias: 'alerts', status: 'failed', acceptedCount: 0, reason: 'boom' }],
      processedAt: nowIso,
    };
    const send = () =>
      app.request('/internal/v1/event-status', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TEST_INTERNAL_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(callback),
      });

    expect(await (await send()).json()).toEqual({ ok: true, outcome: 'applied' });
    expect(await (await send()).json()).toEqual({ ok: true, outcome: 'duplicate' });

    const row = runtime.db.db
      .select()
      .from(pushOutbox)
      .where(eq(pushOutbox.id, 'outbox-dup'))
      .get();
    expect(row).toMatchObject({ hubStatus: 'partial', hubAttempt: 0 });
  });

  it('rejects an unauthenticated callback so the Hub records a permanent failure', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const app = createTestApp(runtime);

    const res = await app.request('/internal/v1/event-status', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ schemaVersion: 1 }),
    });
    expect(res.status).toBe(401);
  });
});
