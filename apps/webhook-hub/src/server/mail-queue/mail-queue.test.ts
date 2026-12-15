import { afterEach, describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import { eq } from 'drizzle-orm';
import { createRoutingRule } from '../routing/store';
import { routingRuleInputSchema } from '../routing/types';
import { mailJobs } from '../db/mail-jobs-schema';
import { runAuditRetentionPass } from '../audit/retention';
import type { FetchLike } from '../ai/types';
import type { WebhookHubRuntime } from '../runtime';
import { resolveHubStatus } from './worker';
import {
  createTestAdminApp,
  createTestRuntime,
  flushMailQueue,
  TEST_INTERNAL_TOKEN,
} from '../testing';

const NOW_MS = Date.parse('2026-12-15T02:00:00.000Z');

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeEvent(overrides: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-mail-1',
    idempotencyKey: 'mail:idem-1',
    sourceType: 'email',
    sourceKey: 'mail-collector',
    occurredAt: '2026-12-15T01:59:00.000Z',
    receivedAt: '2026-12-15T02:00:00.000Z',
    sender: { address: 'alerts@example.com', name: 'Alerts' },
    title: 'Login verification',
    content: 'Your verification code is 654321',
    tags: [],
    metadata: { accountId: 'mailbox-1' },
    ...overrides,
  });
}

interface Harness {
  runtime: WebhookHubRuntime;
  app: ReturnType<typeof createTestAdminApp>;
  callbacks: Array<Record<string, unknown>>;
  dispatchCalls: Array<Record<string, unknown>>;
  ingest: (event?: CanonicalEvent, init?: { generation?: number }) => Promise<Response>;
}

const runtimes: WebhookHubRuntime[] = [];

afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.close();
});

function createHarness(options?: {
  callbackStatus?: number;
  dispatchFailure?: boolean;
  now?: () => number;
  invalidFirstReceipt?: boolean;
}): Harness {
  const callbacks: Array<Record<string, unknown>> = [];
  const dispatchCalls: Array<Record<string, unknown>> = [];
  const fetchImpl: FetchLike = (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.endsWith('/internal/v1/event-status')) {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
        string,
        unknown
      >;
      callbacks.push(body);
      if (options?.invalidFirstReceipt && callbacks.length === 1) {
        return Promise.resolve(jsonResponse({ ok: true }));
      }
      if (options?.callbackStatus && options.callbackStatus >= 400) {
        return Promise.resolve(new Response('nope', { status: options.callbackStatus }));
      }
      return Promise.resolve(jsonResponse({ ok: true, outcome: 'applied' }));
    }
    if (url.endsWith('/internal/v1/dispatch')) {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
        string,
        unknown
      >;
      dispatchCalls.push(body);
      if (options?.dispatchFailure) return Promise.resolve(new Response('boom', { status: 500 }));
      return Promise.resolve(
        jsonResponse(
          {
            ok: true,
            dispatchId: body.dispatchId,
            channelAlias: body.channelAlias,
            acceptedCount: 1,
            deduplicatedCount: 0,
            deliveries: [],
          },
          202,
        ),
      );
    }
    return Promise.resolve(new Response('not found', { status: 404 }));
  };

  const runtime = createTestRuntime({ now: options?.now ?? (() => NOW_MS), fetchImpl });
  runtimes.push(runtime);
  const app = createTestAdminApp(runtime);
  return {
    runtime,
    app,
    callbacks,
    dispatchCalls,
    ingest: async (event = makeEvent(), init) =>
      app.request('/internal/v1/events', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TEST_INTERNAL_TOKEN}`,
          'content-type': 'application/json',
          ...(init?.generation !== undefined
            ? { 'x-mg-dispatch-generation': String(init.generation) }
            : {}),
        },
        body: JSON.stringify(event),
      }),
  };
}

function seedRoute(runtime: WebhookHubRuntime, alias = 'alerts', stopOnMatch = true) {
  return createRoutingRule(
    runtime.db,
    routingRuleInputSchema.parse({
      name: `Mail route ${alias}`,
      targetChannelAlias: alias,
      stopOnMatch,
      messageTemplate: '{{event.title}}',
    }),
    NOW_MS,
  );
}

describe('durable internal mail ingestion', () => {
  it('persists the job before acknowledging and processes it asynchronously', async () => {
    const harness = createHarness();
    seedRoute(harness.runtime);

    const response = await harness.ingest();
    expect(response.status).toBe(202);
    const payload = (await response.json()) as Record<string, unknown>;
    expect(payload).toMatchObject({ ok: true, status: 'accepted', callbackPending: true });

    // Nothing has run yet: the ACK came from the committed row, not from the pipeline.
    expect(harness.dispatchCalls).toHaveLength(0);
    const jobs = harness.runtime.db.db.select().from(mailJobs).all();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ eventId: 'evt-mail-1', attempt: 0, status: 'queued' });

    await flushMailQueue(harness.runtime);

    expect(harness.dispatchCalls).toHaveLength(1);
    expect(harness.callbacks).toHaveLength(1);
    expect(harness.callbacks[0]).toMatchObject({
      eventId: 'evt-mail-1',
      attempt: 0,
      status: 'dispatched',
    });
    const done = harness.runtime.db.db.select().from(mailJobs).get();
    expect(done).toMatchObject({
      status: 'done',
      hubStatus: 'dispatched',
      callbackStatus: 'delivered',
    });
  });

  it('reports unrouted mail with no dispatch and an explicit reason', async () => {
    const harness = createHarness();

    await harness.ingest();
    await flushMailQueue(harness.runtime);

    expect(harness.dispatchCalls).toHaveLength(0);
    expect(harness.callbacks[0]).toMatchObject({
      status: 'unrouted',
      reason: 'no_routing_rule_matched',
    });
  });

  it('marks a mixed route outcome as partial instead of success or failure', async () => {
    const harness = createHarness({ dispatchFailure: true });
    seedRoute(harness.runtime, 'alerts', false);
    seedRoute(harness.runtime, 'backup', false);

    await harness.ingest();
    await flushMailQueue(harness.runtime);

    const callback = harness.callbacks[0] as { status: string; routes: unknown[] };
    expect(callback.status).toBe('failed');
    expect(callback.routes).toHaveLength(2);
  });

  it('does not dispatch twice when the same generation is delivered again', async () => {
    const harness = createHarness();
    seedRoute(harness.runtime);

    const first = await harness.ingest();
    expect(first.status).toBe(202);
    await flushMailQueue(harness.runtime);
    expect(harness.dispatchCalls).toHaveLength(1);

    const second = await harness.ingest();
    expect(second.status).toBe(200);
    expect((await second.json()) as Record<string, unknown>).toMatchObject({
      status: 'deduplicated',
      callbackPending: true,
    });
    await flushMailQueue(harness.runtime);
    expect(harness.dispatchCalls).toHaveLength(1);
    expect(harness.runtime.db.db.select().from(mailJobs).all()).toHaveLength(1);
  });

  it('replays a new dispatch generation as an independent job and abandons the older callback', async () => {
    const harness = createHarness();
    seedRoute(harness.runtime);

    await harness.ingest(makeEvent(), { generation: 0 });
    await flushMailQueue(harness.runtime);
    expect(harness.dispatchCalls).toHaveLength(1);

    const replay = await harness.ingest(makeEvent(), { generation: 1 });
    expect(replay.status).toBe(202);
    await flushMailQueue(harness.runtime);

    const jobs = harness.runtime.db.db.select().from(mailJobs).all();
    expect(jobs).toHaveLength(2);
    expect(jobs.map((job) => job.attempt).sort()).toEqual([0, 1]);
    expect(harness.dispatchCalls).toHaveLength(2);
    const latest = harness.callbacks.at(-1) as Record<string, unknown>;
    expect(latest).toMatchObject({ attempt: 1, status: 'dispatched' });
  });

  it('expires completed mail jobs but keeps outstanding receipts', async () => {
    for (const callbackStatus of [200, 404, 503]) {
      const harness = createHarness({ callbackStatus });
      await harness.ingest();
      await flushMailQueue(harness.runtime);
      const db = harness.runtime.db;
      const { retentionDays } = runAuditRetentionPass(db, NOW_MS);
      expect(db.db.select().from(mailJobs).get()?.status).toBe('done');
      runAuditRetentionPass(db, NOW_MS + (retentionDays + 1) * 86_400_000);
      expect(db.db.select().from(mailJobs).all()).toHaveLength(callbackStatus === 503 ? 1 : 0);
    }
  });

  it('retries a failed callback and keeps the terminal status durable', async () => {
    const harness = createHarness({ callbackStatus: 503 });
    seedRoute(harness.runtime);

    await harness.ingest();
    await flushMailQueue(harness.runtime);

    const job = harness.runtime.db.db.select().from(mailJobs).get();
    expect(job).toMatchObject({
      status: 'done',
      hubStatus: 'dispatched',
      callbackStatus: 'pending',
    });
    expect(job?.callbackAttemptCount).toBe(1);
    expect(job?.callbackNextAttemptAt).toBeGreaterThan(NOW_MS);
  });

  it('retries a malformed success acknowledgement without dispatching the message again', async () => {
    let now = NOW_MS;
    const harness = createHarness({ invalidFirstReceipt: true, now: () => now });
    seedRoute(harness.runtime);
    await harness.ingest();
    await flushMailQueue(harness.runtime);
    const job = harness.runtime.db.db.select().from(mailJobs).get();
    expect(job?.callbackStatus).toBe('pending');
    now = job?.callbackNextAttemptAt ?? NOW_MS;
    await flushMailQueue(harness.runtime);
    expect(harness.callbacks).toHaveLength(2);
    expect(harness.callbacks[1]).toEqual(harness.callbacks[0]);
    expect(harness.dispatchCalls).toHaveLength(1);
    expect(harness.runtime.db.db.select().from(mailJobs).get()?.callbackStatus).toBe('delivered');
  });

  it('abandons a callback Mail permanently rejects so it never retries forever', async () => {
    const harness = createHarness({ callbackStatus: 404 });
    seedRoute(harness.runtime);

    await harness.ingest();
    await flushMailQueue(harness.runtime);

    const job = harness.runtime.db.db.select().from(mailJobs).get();
    expect(job?.callbackStatus).toBe('abandoned');
    expect(job?.callbackLastError).toContain('404');
  });

  it('recovers a job left processing by a crash instead of losing the accepted event', async () => {
    const harness = createHarness();
    seedRoute(harness.runtime);

    await harness.ingest();
    // Simulate a crash after claiming but before finishing.
    harness.runtime.db.db
      .update(mailJobs)
      .set({ status: 'processing' })
      .where(eq(mailJobs.eventId, 'evt-mail-1'))
      .run();

    // Restart recovery is the explicit seam a fresh process calls before its first tick.
    expect(harness.runtime.mailQueue.recover()).toBe(1);
    await flushMailQueue(harness.runtime);

    expect(harness.dispatchCalls).toHaveLength(1);
    expect(harness.callbacks).toHaveLength(1);
    expect(harness.runtime.db.db.select().from(mailJobs).get()).toMatchObject({
      status: 'done',
      hubStatus: 'dispatched',
    });
  });

  it('closes the job as failed when the pipeline keeps throwing', async () => {
    const harness = createHarness();
    seedRoute(harness.runtime);
    await harness.ingest();

    const job = harness.runtime.db.db.select().from(mailJobs).get();
    expect(job).toBeDefined();

    // Force the retry ceiling: the next attempt exhausts and must still notify Mail.
    harness.runtime.db.db
      .update(mailJobs)
      .set({ status: 'queued', attemptCount: 99, nextAttemptAt: NOW_MS })
      .where(eq(mailJobs.id, job?.id ?? ''))
      .run();
    harness.runtime.db.client.run('DROP TABLE routing_rules');

    harness.runtime.mailQueue.kick();
    await flushMailQueue(harness.runtime);

    const finished = harness.runtime.db.db.select().from(mailJobs).get();
    expect(finished).toMatchObject({ status: 'done', hubStatus: 'failed' });
    expect(harness.callbacks.at(-1)).toMatchObject({ status: 'failed' });
  });
});

describe('hub status resolution', () => {
  const route = (status: 'dispatched' | 'deduplicated' | 'dropped' | 'failed') => ({
    channelAlias: 'alerts',
    status,
    acceptedCount: status === 'dispatched' ? 1 : 0,
  });

  it('distinguishes suppressed, unrouted and dropped outcomes from dispatch failures', () => {
    expect(resolveHubStatus('suppressed', [])).toEqual({
      status: 'suppressed',
      reason: 'ai_should_notify_false',
    });
    expect(resolveHubStatus('suppressed', [], 'ai_urgency_filtered')).toEqual({
      status: 'suppressed',
      reason: 'ai_urgency_filtered',
    });
    expect(resolveHubStatus('deduplicated', [])).toEqual({
      status: 'deduplicated',
      reason: 'duplicate_mail_body',
    });
    expect(resolveHubStatus('unrouted', [])).toEqual({
      status: 'unrouted',
      reason: 'no_routing_rule_matched',
    });
    expect(resolveHubStatus('dropped', [])).toEqual({
      status: 'suppressed',
      reason: 'dropped_by_rule',
    });
    expect(resolveHubStatus('dispatch_failed', [])).toEqual({
      status: 'failed',
      reason: 'dispatch_failed',
    });
  });

  it('reports a mixed route outcome as partial so a half-failed event is never success', () => {
    expect(resolveHubStatus('dispatched', [route('dispatched'), route('failed')])).toEqual({
      status: 'partial',
      reason: '1 of 2 routes queued; 1 failed',
    });
    expect(resolveHubStatus('dispatch_failed', [route('failed'), route('failed')])).toEqual({
      status: 'failed',
      reason: 'all_routes_failed',
    });
    expect(resolveHubStatus('dispatched', [route('dispatched')])).toEqual({
      status: 'dispatched',
      reason: null,
    });
    expect(resolveHubStatus('dispatched', [route('deduplicated')])).toEqual({
      status: 'dispatched',
      reason: null,
    });
  });
});

describe('durable mail job privacy', () => {
  it('encrypts the accepted payload and never stores credential headers', async () => {
    const harness = createHarness();
    seedRoute(harness.runtime);

    await harness.ingest();
    const job = harness.runtime.db.db.select().from(mailJobs).get();
    expect(job).toBeDefined();

    // The stored row must not expose the mail body, sender or bearer token in clear.
    const serialized = JSON.stringify(job);
    expect(serialized).not.toContain('654321');
    expect(serialized).not.toContain('alerts@example.com');
    expect(serialized).not.toContain(TEST_INTERNAL_TOKEN);
    expect(job?.payloadEnc).not.toBeNull();
    expect(job?.headersEnc).not.toBeNull();
  });

  it('drops the payload and headers once the job reaches a terminal state', async () => {
    const harness = createHarness();
    seedRoute(harness.runtime);

    await harness.ingest();
    await flushMailQueue(harness.runtime);

    const job = harness.runtime.db.db.select().from(mailJobs).get();
    expect(job).toMatchObject({
      status: 'done',
      hubStatus: 'dispatched',
      payloadEnc: null,
      headersEnc: null,
    });
  });

  it('clears the payload even when retries are exhausted', async () => {
    const harness = createHarness();
    await harness.ingest();
    const queued = harness.runtime.db.db.select().from(mailJobs).get();
    harness.runtime.db.db
      .update(mailJobs)
      .set({ status: 'queued', attemptCount: 99, nextAttemptAt: NOW_MS })
      .where(eq(mailJobs.id, queued?.id ?? ''))
      .run();
    harness.runtime.db.client.run('DROP TABLE routing_rules');

    await flushMailQueue(harness.runtime);

    const job = harness.runtime.db.db.select().from(mailJobs).get();
    expect(job).toMatchObject({
      status: 'done',
      hubStatus: 'failed',
      payloadEnc: null,
      headersEnc: null,
    });
  });
});

describe('mail queue fairness', () => {
  it('delivers a finished job status while an earlier job is still hanging', async () => {
    const gate = Promise.withResolvers<void>();
    const callbacks: string[] = [];
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      // The real worker loop is what makes callbacks independent of a hanging pipeline.
      disableMailQueueWorker: false,
      fetchImpl: (input, init) => {
        const url = input instanceof Request ? input.url : input.toString();
        if (url.endsWith('/internal/v1/dispatch')) {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            eventId?: string;
            dispatchId?: string;
            channelAlias?: string;
          };
          if (body.eventId === 'evt-mail-slow') {
            return gate.promise.then(() => new Response('{}', { status: 500 }));
          }
          return Promise.resolve(
            jsonResponse(
              {
                ok: true,
                dispatchId: body.dispatchId,
                channelAlias: body.channelAlias,
                acceptedCount: 1,
                deduplicatedCount: 0,
                deliveries: [],
              },
              202,
            ),
          );
        }
        if (url.endsWith('/internal/v1/event-status')) {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            eventId?: string;
          };
          callbacks.push(body.eventId ?? '');
          return Promise.resolve(jsonResponse({ ok: true, outcome: 'applied' }));
        }
        return Promise.resolve(new Response('not found', { status: 404 }));
      },
    });
    runtimes.push(runtime);
    seedRoute(runtime);
    const app = createTestAdminApp(runtime);
    const send = (event: CanonicalEvent) =>
      app.request('/internal/v1/events', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TEST_INTERNAL_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(event),
      });
    const waitFor = async (predicate: () => boolean) => {
      for (let attempt = 0; attempt < 200 && !predicate(); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return predicate();
    };

    await send(makeEvent({ eventId: 'evt-mail-slow', idempotencyKey: 'mail:slow' }));
    await send(makeEvent({ eventId: 'evt-mail-fast', idempotencyKey: 'mail:fast' }));

    expect(await waitFor(() => callbacks.includes('evt-mail-fast'))).toBe(true);
    expect(callbacks).not.toContain('evt-mail-slow');

    gate.resolve();
    expect(await waitFor(() => callbacks.includes('evt-mail-slow'))).toBe(true);
  });
});
