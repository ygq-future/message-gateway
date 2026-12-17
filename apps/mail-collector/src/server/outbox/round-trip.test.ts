import { afterEach, describe, expect, it } from 'bun:test';
import {
  canonicalEventSchema,
  type CanonicalEvent,
  type MailEventStatusCallback,
} from '@mg/shared';
import { eq } from 'drizzle-orm';
import { pushOutbox } from '../db';
import { applyMailEventStatus } from '../routes/internal';
import { createTestApp, createTestRuntime } from '../testing';
import type { MailCollectorRuntime } from '../runtime';
import type { DeliverToHub } from './worker';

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
 * End-to-end Mail side: the worker hands the event to the in-process Hub seam, that Hub replies
 * `callbackPending`, then delivers a real status callback through the in-process callback seam.
 * Everything after the seam (ACK parsing, generation bookkeeping, callback apply) runs through
 * production code.
 */
describe('mail ↔ hub async status round trip', () => {
  it('moves the row from accepted to the Hub outcome via the callback seam', async () => {
    const event = makeEvent();
    const runtimeRef: { current: MailCollectorRuntime | undefined } = { current: undefined };
    const callbacks: MailEventStatusCallback[] = [];
    const outcomes: Array<{ ok: true; outcome: string }> = [];

    const deliverToHub: DeliverToHub = (input) => {
      const parsed = canonicalEventSchema.parse(JSON.parse(input.payloadJson));
      expect(parsed.eventId).toBe(event.eventId);
      expect(input.generation).toBe(0);
      expect(input.headers['x-mg-dispatch-generation']).toBe('0');

      const callback: MailEventStatusCallback = {
        schemaVersion: 1,
        eventId: event.eventId,
        idempotencyKey: event.idempotencyKey,
        attempt: input.generation,
        status: 'dispatched',
        routes: [{ channelAlias: 'alerts', status: 'dispatched', acceptedCount: 1 }],
        processedAt: new Date(NOW_MS).toISOString(),
      };
      callbacks.push(callback);

      const runtime = runtimeRef.current;
      if (!runtime) throw new Error('runtime not ready');
      outcomes.push(applyMailEventStatus(runtime, callback));
      return Promise.resolve({
        status: 202,
        body: {
          ok: true,
          eventId: event.eventId,
          idempotencyKey: event.idempotencyKey,
          status: 'accepted',
          callbackPending: true,
          jobId: 'job-1',
        },
      });
    };

    const runtime = createTestRuntime({ now: () => NOW_MS, deliverToHub });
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
    expect(outcomes).toEqual([{ ok: true, outcome: 'applied' }]);
    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, 'outbox-1')).get();
    expect(row).toMatchObject({
      status: 'delivered',
      hubStatus: 'dispatched',
      hubAttempt: 0,
    });
    expect(row?.hubRoutesJson).toContain('alerts');
  });

  it('keeps a terminal status when a duplicate callback is replayed by the Hub', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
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

    const callback: MailEventStatusCallback = {
      schemaVersion: 1,
      eventId: event.eventId,
      idempotencyKey: event.idempotencyKey,
      attempt: 0,
      status: 'partial',
      reason: '1 of 2 routes queued; 1 failed',
      routes: [{ channelAlias: 'alerts', status: 'failed', acceptedCount: 0, reason: 'boom' }],
      processedAt: nowIso,
    };

    expect(applyMailEventStatus(runtime, callback)).toEqual({ ok: true, outcome: 'applied' });
    expect(applyMailEventStatus(runtime, callback)).toEqual({ ok: true, outcome: 'duplicate' });

    const row = runtime.db.db
      .select()
      .from(pushOutbox)
      .where(eq(pushOutbox.id, 'outbox-dup'))
      .get();
    expect(row).toMatchObject({ hubStatus: 'partial', hubAttempt: 0 });
  });

  it('keeps the status callback off HTTP now that the Hub calls the in-process seam', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const app = createTestApp(runtime);

    const res = await app.request('/internal/v1/event-status', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ schemaVersion: 1 }),
    });
    expect(res.status).toBe(404);
  });
});
