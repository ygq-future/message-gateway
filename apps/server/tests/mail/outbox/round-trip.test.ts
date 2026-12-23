import { afterEach, describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import { eq } from 'drizzle-orm';
import { pushOutbox } from '../../../src/mail/db';
import { createTestApp, createTestRuntime } from '../testing';
import type { MailCollectorRuntime } from '../../../src/mail/runtime';
import type { DeliverToHub } from '../../../src/mail/outbox/worker';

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
 * End-to-end Mail side: the outbox worker hands the event to the in-process Hub seam, which
 * processes it and returns the terminal `hubOutcome` directly. Generation bookkeeping and status
 * application complete in a single atomic update.
 */
describe('mail ↔ hub direct outcome round trip', () => {
  it('applies the returned hubOutcome directly onto push_outbox in one atomic update', async () => {
    const event = makeEvent();

    const deliverToHub: DeliverToHub = (input) => {
      const parsed = canonicalEventSchema.parse(JSON.parse(input.payloadJson));
      expect(parsed.eventId).toBe(event.eventId);
      expect(input.generation).toBe(0);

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

    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, 'outbox-1')).get();
    expect(row).toMatchObject({
      status: 'delivered',
      hubStatus: 'dispatched',
      hubAttempt: 0,
    });
    expect(row?.hubRoutesJson).toContain('alerts');
  });

  it('ignores a stale completion if dispatchAttempt was bumped while in flight', async () => {
    const event = makeEvent();
    const ref: { runtime?: MailCollectorRuntime } = {};
    const deliverToHub: DeliverToHub = (input) => {
      expect(input.generation).toBe(0);
      // Simulate a concurrent manual replay bumping dispatchAttempt before completion lands.
      ref.runtime?.db.db
        .update(pushOutbox)
        .set({ dispatchAttempt: 1 })
        .where(eq(pushOutbox.id, 'outbox-race'))
        .run();
      return Promise.resolve({
        ok: true,
        hubOutcome: {
          status: 'failed',
          reason: 'stale',
          routes: [],
          processedAt: new Date(NOW_MS).toISOString(),
        },
      });
    };

    const changedIds: string[][] = [];
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      deliverToHub,
      onOutboxChange: (ids) => changedIds.push(ids),
    });
    ref.runtime = runtime;
    runtimes.push(runtime);
    const nowIso = new Date(NOW_MS).toISOString();
    runtime.db.db
      .insert(pushOutbox)
      .values({
        id: 'outbox-race',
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

    const row = runtime.db.db
      .select()
      .from(pushOutbox)
      .where(eq(pushOutbox.id, 'outbox-race'))
      .get();
    expect(row?.dispatchAttempt).toBe(1);
    expect(row?.hubStatus).toBeNull();
    // Only the initial claim event fires; the stale 0-row completion must not emit a change event.
    expect(changedIds).toEqual([['outbox-race']]);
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
