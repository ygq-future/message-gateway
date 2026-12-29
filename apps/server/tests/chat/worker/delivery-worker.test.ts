import { afterEach, describe, expect, it } from 'bun:test';
import { encryptSecret } from '@mg/shared';
import { eq } from 'drizzle-orm';
import { DELIVERY_DEFAULTS } from '../../../src/chat/defaults';
import {
  deliveryJobs,
  openChatGatewayDatabase,
  providerAccounts,
  type ChatGatewayDbHandle,
} from '../../../src/chat/db';
import {
  createDefaultProviderRegistry,
  providerAccountSecretAad,
  type FetchLike,
} from '../../../src/chat/providers';
import { DeliveryWorker } from '../../../src/chat/worker/delivery-worker';

const ENCRYPT_KEY = 'a'.repeat(64);
const openHandles: ChatGatewayDbHandle[] = [];

afterEach(() => {
  while (openHandles.length > 0) {
    openHandles.pop()?.close();
  }
});

function setupDbWithTelegramAccount(nowMs: number): ChatGatewayDbHandle {
  const db = openChatGatewayDatabase(':memory:');
  openHandles.push(db);
  const nowIso = new Date(nowMs).toISOString();
  db.db
    .insert(providerAccounts)
    .values({
      id: 'acc-tg-1',
      providerType: 'telegram',
      name: 'Retry Test TG Bot',
      enabled: true,
      configJson: JSON.stringify({}),
      secretEnc: encryptSecret(
        JSON.stringify({ botToken: '123456:RETRY_TEST_TOKEN' }),
        ENCRYPT_KEY,
        providerAccountSecretAad('acc-tg-1'),
      ),
      proxyUrl: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();
  return db;
}

function enqueueJob(db: ChatGatewayDbHandle, id: string, dispatchId: string, nowMs: number): void {
  const nowIso = new Date(nowMs).toISOString();
  db.db
    .insert(deliveryJobs)
    .values({
      id,
      dispatchId,
      channelAliasId: 'alias-1',
      channelAlias: 'alerts',
      bindingId: 'binding-1',
      providerAccountId: 'acc-tg-1',
      providerType: 'telegram',
      targetType: 'chat',
      targetId: '555000',
      title: 'Alert',
      content: 'Disk 99%',
      format: 'text',
      urgency: 'critical',
      metadataJson: '{}',
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 5,
      nextAttemptAt: nowMs,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();
}

describe('DeliveryWorker retry backoff, dead-letter queue, and redrive', () => {
  it('retries transient 5xx/timeout errors with exponential backoff (5s->30s->2m->10m), moves to dead_letter on 5th failure, and delivers on manual redrive', async () => {
    let nowMs = Date.parse('2026-12-10T08:00:00.000Z');
    const db = setupDbWithTelegramAccount(nowMs);
    enqueueJob(db, 'job-retry-1', 'disp-retry-1', nowMs);

    let callCount = 0;
    let shouldFail = true;
    const fetchMock: FetchLike = () => {
      callCount += 1;
      if (shouldFail) {
        if (callCount === 2) {
          const timeoutErr = new Error('The operation timed out');
          timeoutErr.name = 'AbortError';
          return Promise.reject(timeoutErr);
        }
        return Promise.resolve(
          Response.json(
            { ok: false, error_code: 503, description: 'Service Unavailable' },
            { status: 503 },
          ),
        );
      }
      return Promise.resolve(Response.json({ ok: true, result: { message_id: 9001 } }));
    };

    const providers = createDefaultProviderRegistry({ fetch: fetchMock, now: () => nowMs });
    const worker = new DeliveryWorker({
      db,
      providers,
      encryptKey: ENCRYPT_KEY,
      now: () => nowMs,
    });

    const expectedDelays = [5_000, 30_000, 120_000, 600_000];
    expect(DELIVERY_DEFAULTS.backoffScheduleMs).toEqual([
      5_000, 30_000, 120_000, 600_000, 1_800_000,
    ]);

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const processed = await worker.processOnce();
      expect(processed).toBe(1);

      const row = db.db.select().from(deliveryJobs).where(eq(deliveryJobs.id, 'job-retry-1')).get();
      expect(row?.status).toBe('retrying');
      expect(row?.attemptCount).toBe(attempt);
      const expectedDelay = expectedDelays[attempt - 1] ?? 0;
      expect(row?.nextAttemptAt).toBe(nowMs + expectedDelay);

      // Advancing 1ms before due time must NOT execute the job early
      nowMs += expectedDelay - 1;
      expect(await worker.processOnce()).toBe(0);
      nowMs += 1;
    }

    // 5th failure transitions job directly to dead_letter
    expect(await worker.processOnce()).toBe(1);
    const dlqRow = db.db
      .select()
      .from(deliveryJobs)
      .where(eq(deliveryJobs.id, 'job-retry-1'))
      .get();
    expect(dlqRow?.status).toBe('dead_letter');
    expect(dlqRow?.attemptCount).toBe(5);
    expect(dlqRow?.lastError).toContain('Service Unavailable');
    expect(callCount).toBe(5);

    // Dead-letter jobs are never auto-retried
    nowMs += 3_600_000;
    expect(await worker.processOnce()).toBe(0);

    // Upstream recovers and operator manually redrives
    shouldFail = false;
    const redriveOutcome = worker.redriveJob('job-retry-1');
    expect(redriveOutcome.ok).toBe(true);
    await worker.flush();

    const afterRedrive = db.db
      .select()
      .from(deliveryJobs)
      .where(eq(deliveryJobs.id, 'job-retry-1'))
      .get();
    expect(afterRedrive?.status).toBe('delivered');
    expect(afterRedrive?.providerMessageId).toBe('9001');
    expect(afterRedrive?.lastError).toBeNull();
    await worker.stop();
  });

  it('recovers stale processing jobs on startup and supports batch redrive of dead letters', async () => {
    const nowMs = Date.parse('2026-12-10T09:00:00.000Z');
    const db = setupDbWithTelegramAccount(nowMs);
    enqueueJob(db, 'job-stale', 'disp-stale', nowMs);
    enqueueJob(db, 'job-dlq-1', 'disp-dlq-1', nowMs);
    enqueueJob(db, 'job-dlq-2', 'disp-dlq-2', nowMs);

    db.db
      .update(deliveryJobs)
      .set({ status: 'processing' })
      .where(eq(deliveryJobs.id, 'job-stale'))
      .run();
    db.db
      .update(deliveryJobs)
      .set({ status: 'dead_letter', attemptCount: 5, lastError: '502 Bad Gateway' })
      .where(eq(deliveryJobs.id, 'job-dlq-1'))
      .run();
    db.db
      .update(deliveryJobs)
      .set({ status: 'dead_letter', attemptCount: 5, lastError: '502 Bad Gateway' })
      .where(eq(deliveryJobs.id, 'job-dlq-2'))
      .run();

    const providers = createDefaultProviderRegistry({
      fetch: () => Promise.resolve(Response.json({ ok: true, result: { message_id: 42 } })),
      now: () => nowMs,
    });
    const worker = new DeliveryWorker({
      db,
      providers,
      encryptKey: ENCRYPT_KEY,
      now: () => nowMs,
    });

    expect(worker.recoverStaleProcessingJobs()).toBe(1);
    expect(await worker.processOnce()).toBe(1);
    expect(
      db.db.select().from(deliveryJobs).where(eq(deliveryJobs.id, 'job-stale')).get()?.status,
    ).toBe('delivered');

    const batch = worker.redriveBatch({ status: 'dead_letter' });
    expect(batch.redrivenCount).toBe(2);
    expect(batch.ids).toEqual(['job-dlq-1', 'job-dlq-2']);
    await worker.flush();

    expect(
      db.db.select().from(deliveryJobs).where(eq(deliveryJobs.id, 'job-dlq-1')).get()?.status,
    ).toBe('delivered');
    expect(
      db.db.select().from(deliveryJobs).where(eq(deliveryJobs.id, 'job-dlq-2')).get()?.status,
    ).toBe('delivered');
    await worker.stop();
  });

  it('records queue wait, attempt duration, and total delivery duration on delivered jobs', async () => {
    const baseMs = Date.parse('2026-12-10T09:00:00.000Z');
    const db = setupDbWithTelegramAccount(baseMs);
    enqueueJob(db, 'job-timing-1', 'disp-timing-1', baseMs);

    let clock = baseMs;
    const providers = createDefaultProviderRegistry({
      fetch: () => Promise.resolve(Response.json({ ok: true, result: { message_id: 77 } })),
      now: () => clock,
    });
    const worker = new DeliveryWorker({
      db,
      providers,
      encryptKey: ENCRYPT_KEY,
      now: () => {
        clock += 10;
        return clock;
      },
    });

    expect(await worker.processOnce()).toBe(1);
    const row = db.db.select().from(deliveryJobs).where(eq(deliveryJobs.id, 'job-timing-1')).get();
    expect(row?.status).toBe('delivered');
    expect(row?.queueWaitMs).toBeGreaterThan(0);
    expect(row?.lastAttemptDurationMs).toBeGreaterThan(0);
    expect(row?.totalDurationMs).toBeGreaterThanOrEqual(row?.lastAttemptDurationMs ?? 0);
    expect(row?.lastAttemptStartedAt).toBeTruthy();
  });

  it('requeues all remaining claimed jobs cleanly when stopped mid-batch', async () => {
    const nowMs = Date.parse('2026-12-10T10:00:00.000Z');
    const db = setupDbWithTelegramAccount(nowMs);
    enqueueJob(db, 'job-stop-1', 'disp-stop-1', nowMs);
    enqueueJob(db, 'job-stop-2', 'disp-stop-2', nowMs);
    enqueueJob(db, 'job-stop-3', 'disp-stop-3', nowMs);

    let stopTriggered = false;
    const holder: { worker?: DeliveryWorker } = {};
    const providers = createDefaultProviderRegistry({
      fetch: () => {
        if (!stopTriggered) {
          stopTriggered = true;
          void holder.worker?.stop();
        }
        return Promise.resolve(Response.json({ ok: true, result: { message_id: 55 } }));
      },
      now: () => nowMs,
    });
    const worker = new DeliveryWorker({
      db,
      providers,
      encryptKey: ENCRYPT_KEY,
      now: () => nowMs,
    });
    holder.worker = worker;
    await worker.processOnce();
    await worker.stop();

    expect(
      db.db.select().from(deliveryJobs).where(eq(deliveryJobs.id, 'job-stop-1')).get()?.status,
    ).toBe('delivered');
    expect(
      db.db.select().from(deliveryJobs).where(eq(deliveryJobs.id, 'job-stop-2')).get()?.status,
    ).toBe('pending');
    expect(
      db.db.select().from(deliveryJobs).where(eq(deliveryJobs.id, 'job-stop-3')).get()?.status,
    ).toBe('pending');
  });

  it('requeues an in-flight job aborted by worker.stop() without consuming attempts or dead-lettering', async () => {
    const nowMs = Date.parse('2026-12-10T11:00:00.000Z');
    const db = setupDbWithTelegramAccount(nowMs);
    enqueueJob(db, 'job-abort-1', 'disp-abort-1', nowMs);
    // Place job on its final attempt so any false markFailed() would dead-letter it
    db.db
      .update(deliveryJobs)
      .set({ attemptCount: 4 })
      .where(eq(deliveryJobs.id, 'job-abort-1'))
      .run();

    const started = Promise.withResolvers<void>();
    const providers = createDefaultProviderRegistry({
      fetch: (_input, init) => {
        const pending = Promise.withResolvers<Response>();
        started.resolve();
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          pending.reject(abortErr);
        });
        return pending.promise;
      },
      now: () => nowMs,
    });

    const worker = new DeliveryWorker({
      db,
      providers,
      encryptKey: ENCRYPT_KEY,
      now: () => nowMs,
    });

    const runPromise = worker.processOnce();
    await started.promise;
    await worker.stop();
    await runPromise;

    const row = db.db.select().from(deliveryJobs).where(eq(deliveryJobs.id, 'job-abort-1')).get();
    expect(row?.status).toBe('pending');
    expect(row?.attemptCount).toBe(4);
    expect(row?.lastError).toBeNull();
  });
});
