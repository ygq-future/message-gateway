import { afterEach, describe, expect, it } from 'bun:test';
import { canonicalEventSchema, healthPayloadSchema } from '@mg/shared';
import { eq } from 'drizzle-orm';
import { pushOutbox } from '../../src/mail/db';
import { createMailCollectorApp } from '../../src/mail';
import { createTestApp, createTestRuntime } from './testing';
import type { MailCollectorRuntime } from '../../src/mail/runtime';

const NOW_MS = Date.parse('2026-12-15T02:00:00.000Z');
const runtimes: MailCollectorRuntime[] = [];

afterEach(async () => {
  while (runtimes.length > 0) {
    const runtime = runtimes.pop();
    if (runtime) await runtime.close();
  }
});

describe('mail-collector server', () => {
  it('returns a schema-valid health payload on GET /api/health', async () => {
    const runtime = createTestRuntime();
    runtimes.push(runtime);
    const app = createTestApp(runtime);
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    const body = healthPayloadSchema.parse(await res.json());
    expect(body.service).toBe('mail-collector');
  });

  it('serves module routes without binding a console listener', async () => {
    const runtime = createTestRuntime();
    runtimes.push(runtime);
    const app = createMailCollectorApp(runtime);

    const res = await app.request('http://127.0.0.1:3100/api/health');
    expect(res.status).toBe(200);
    expect(healthPayloadSchema.parse(await res.json()).service).toBe('mail-collector');

    const accounts = await app.request('http://127.0.0.1:3100/api/accounts');
    expect(accounts.status).toBe(200);
  });

  it('delivers queued events through the in-process deliverToHub seam', async () => {
    const event = canonicalEventSchema.parse({
      schemaVersion: 1,
      eventId: 'evt-index-1',
      idempotencyKey: 'mail:index-1',
      sourceType: 'email',
      sourceKey: 'mail-collector',
      occurredAt: '2026-12-15T01:59:00.000Z',
      receivedAt: '2026-12-15T02:00:00.000Z',
      sender: { address: 'alerts@example.com' },
      title: 'Index event',
      content: 'Body',
      tags: [],
      metadata: {},
    });
    const deliveries: Array<{ payloadJson: string; generation: number }> = [];
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      deliverToHub: (input) => {
        deliveries.push({ payloadJson: input.payloadJson, generation: input.generation });
        return Promise.resolve({
          status: 202,
          body: {
            ok: true,
            eventId: event.eventId,
            idempotencyKey: event.idempotencyKey,
            status: 'accepted',
          },
        });
      },
    });
    runtimes.push(runtime);
    const nowIso = new Date(NOW_MS).toISOString();
    runtime.db.db
      .insert(pushOutbox)
      .values({
        id: 'outbox-index-1',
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

    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.generation).toBe(0);
    expect(canonicalEventSchema.parse(JSON.parse(deliveries[0]?.payloadJson ?? '')).eventId).toBe(
      event.eventId,
    );
    const row = runtime.db.db
      .select()
      .from(pushOutbox)
      .where(eq(pushOutbox.id, 'outbox-index-1'))
      .get();
    expect(row?.status).toBe('delivered');
  });

  it('fails closed when no in-process Hub seam is wired', async () => {
    const event = canonicalEventSchema.parse({
      schemaVersion: 1,
      eventId: 'evt-index-2',
      idempotencyKey: 'mail:index-2',
      sourceType: 'email',
      sourceKey: 'mail-collector',
      occurredAt: '2026-12-15T01:59:00.000Z',
      receivedAt: '2026-12-15T02:00:00.000Z',
      sender: { address: 'alerts@example.com' },
      title: 'Unwired event',
      content: 'Body',
      tags: [],
      metadata: {},
    });
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const nowIso = new Date(NOW_MS).toISOString();
    runtime.db.db
      .insert(pushOutbox)
      .values({
        id: 'outbox-index-2',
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
      .where(eq(pushOutbox.id, 'outbox-index-2'))
      .get();
    expect(row).toMatchObject({ status: 'pending', attemptCount: 1 });
    expect(row?.lastError).toContain('Hub is not wired');
  });
});
