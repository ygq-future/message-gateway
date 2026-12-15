import { afterEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { canonicalEventSchema } from '@mg/shared';
import { eq } from 'drizzle-orm';
import { pushOutbox, type MailCollectorDbHandle } from '../db';
import { createTestRuntime, TEST_INTERNAL_TOKEN } from '../testing';
import type { MailCollectorRuntime } from '../runtime';
import type { FetchLike } from './worker';

const NOW_MS = Date.parse('2026-12-12T02:00:00.000Z');

function buildEvent(idempotencyKey: string) {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: randomUUID(),
    idempotencyKey,
    sourceType: 'email',
    sourceKey: 'mail-collector',
    occurredAt: '2026-12-12T01:59:00.000Z',
    receivedAt: '2026-12-12T02:00:00.000Z',
    sender: { address: 'alerts@example.com' },
    title: 'Outbox event',
    content: 'Body',
    tags: ['email'],
    metadata: { uid: 3 },
  });
}

function insertOutbox(
  db: MailCollectorDbHandle,
  idempotencyKey: string,
  nowMs: number,
  options: { attemptCount?: number; nextAttemptAt?: number } = {},
): string {
  const event = buildEvent(idempotencyKey);
  const id = randomUUID();
  const nowIso = new Date(nowMs).toISOString();
  db.db
    .insert(pushOutbox)
    .values({
      id,
      eventId: event.eventId,
      idempotencyKey: event.idempotencyKey,
      sourceKey: event.sourceKey,
      payloadJson: JSON.stringify(event),
      status: 'pending',
      attemptCount: options.attemptCount ?? 0,
      nextAttemptAt: options.nextAttemptAt ?? nowMs,
      lastError: null,
      lastStatusCode: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      deliveredAt: null,
    })
    .run();
  return id;
}

const runtimes: MailCollectorRuntime[] = [];

afterEach(async () => {
  while (runtimes.length > 0) {
    const runtime = runtimes.pop();
    if (runtime) await runtime.close();
  }
});

describe('PushOutboxWorker retry seam', () => {
  it('backs off while the Hub is unreachable and drains once it recovers', async () => {
    let nowMs = NOW_MS;
    let reachable = false;
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    const fetchImpl: FetchLike = (url, init) => {
      requests.push({ url, init });
      if (!reachable) return Promise.reject(new Error('ECONNREFUSED'));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            eventId: 'evt-1',
            idempotencyKey: 'mail:account:INBOX:100:3',
            status: 'accepted',
          }),
          { status: 202, headers: { 'content-type': 'application/json' } },
        ),
      );
    };
    const runtime = createTestRuntime({
      now: () => nowMs,
      fetchImpl,
      hubBaseUrl: 'http://hub.test:3001',
    });
    runtimes.push(runtime);
    const id = insertOutbox(runtime.db, 'mail:account:INBOX:100:3', NOW_MS);

    expect(await runtime.outbox.processOnce()).toBe(1);
    let row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row?.status).toBe('pending');
    expect(row?.attemptCount).toBe(1);
    expect(row?.nextAttemptAt).toBe(NOW_MS + 5_000);
    expect(row?.lastError).toContain('ECONNREFUSED');

    nowMs += 5_000;
    reachable = true;
    expect(await runtime.outbox.processOnce()).toBe(1);
    row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row?.status).toBe('delivered');
    expect(row?.deliveredAt).not.toBeNull();

    const last = requests[requests.length - 1];
    expect(last?.url).toBe('http://hub.test:3001/internal/v1/events');
    const headers = last?.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${TEST_INTERNAL_TOKEN}`);
    const requestBody = last?.init?.body;
    if (typeof requestBody !== 'string') throw new Error('Expected a JSON string body');
    const body = canonicalEventSchema.parse(JSON.parse(requestBody));
    expect(body.idempotencyKey).toBe('mail:account:INBOX:100:3');

    expect(await runtime.outbox.processOnce()).toBe(0);
  });

  it('parks permanent 4xx failures until an operator retries them', async () => {
    const nowMs = NOW_MS;
    let status = 400;
    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        new Response(JSON.stringify({ ok: false, error: 'Invalid event' }), { status }),
      );
    const runtime = createTestRuntime({ now: () => nowMs, fetchImpl });
    runtimes.push(runtime);
    const id = insertOutbox(runtime.db, 'mail:account:INBOX:100:4', NOW_MS);

    await runtime.outbox.processOnce();
    let row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row?.status).toBe('failed');
    expect(row?.lastStatusCode).toBe(400);

    status = 202;
    const outcome = runtime.outbox.retryJob(id);
    expect(outcome.ok).toBe(true);

    await runtime.outbox.flush();
    row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row?.status).toBe('delivered');
    expect(row?.attemptCount).toBe(0);
  });

  it('parks a row as failed once the automatic attempt cap is reached', async () => {
    let nowMs = NOW_MS;
    const fetchImpl: FetchLike = () => Promise.reject(new Error('ECONNREFUSED'));
    const runtime = createTestRuntime({
      now: () => nowMs,
      fetchImpl,
      hubBaseUrl: 'http://hub.test:3001',
      outboxMaxAttemptCount: 3,
    });
    runtimes.push(runtime);
    const id = insertOutbox(runtime.db, 'mail:account:INBOX:100:6', NOW_MS);

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      await runtime.outbox.processOnce();
      const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
      expect(row).toMatchObject({ status: 'pending', attemptCount: attempt });
      nowMs = row?.nextAttemptAt ?? nowMs;
    }

    await runtime.outbox.processOnce();
    const parked = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(parked).toMatchObject({ status: 'failed', attemptCount: 3 });
    expect(parked?.lastError).toContain('ECONNREFUSED');

    // Parked rows stop being claimed automatically but stay retryable by an operator.
    expect(await runtime.outbox.processOnce()).toBe(0);
    expect(runtime.outbox.retryJob(id).ok).toBe(true);
  });

  it('still tries a row whose stored attempt count already exceeds the cap', async () => {
    // Upgrade path: rows written by an older build may carry attempt counts past the new cap.
    // They must get one real attempt and only park if that attempt fails.
    let nowMs = NOW_MS;
    let reachable = false;
    const fetchImpl: FetchLike = () => {
      if (!reachable) return Promise.reject(new Error('ECONNREFUSED'));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            eventId: 'evt-over-cap',
            idempotencyKey: 'mail:account:INBOX:100:7',
            status: 'accepted',
            callbackPending: true,
          }),
          { status: 202, headers: { 'content-type': 'application/json' } },
        ),
      );
    };
    const runtime = createTestRuntime({
      now: () => nowMs,
      fetchImpl,
      hubBaseUrl: 'http://hub.test:3001',
      outboxMaxAttemptCount: 10,
    });
    runtimes.push(runtime);
    const id = insertOutbox(runtime.db, 'mail:account:INBOX:100:7', NOW_MS, { attemptCount: 11 });

    reachable = true;
    expect(await runtime.outbox.processOnce()).toBe(1);
    const delivered = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(delivered?.status).toBe('delivered');
    expect(delivered?.deliveredAt).not.toBeNull();

    const failingId = insertOutbox(runtime.db, 'mail:account:INBOX:100:8', NOW_MS, {
      attemptCount: 11,
    });
    reachable = false;
    nowMs += 1;
    expect(await runtime.outbox.processOnce()).toBe(1);
    const parked = runtime.db.db
      .select()
      .from(pushOutbox)
      .where(eq(pushOutbox.id, failingId))
      .get();
    expect(parked).toMatchObject({ status: 'failed', attemptCount: 12 });
  });

  it('requeues rows left processing by an unclean shutdown', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    runtimes.push(runtime);
    const id = insertOutbox(runtime.db, 'mail:account:INBOX:100:5', NOW_MS);
    runtime.db.db
      .update(pushOutbox)
      .set({ status: 'processing' })
      .where(eq(pushOutbox.id, id))
      .run();

    expect(runtime.outbox.recoverStaleProcessingJobs()).toBe(1);
    const row = runtime.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, id)).get();
    expect(row?.status).toBe('pending');
  });
});
