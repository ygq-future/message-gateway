import { randomUUID } from 'node:crypto';
import {
  decryptSecret,
  encryptSecret,
  type CanonicalEvent,
  type MailHubFinalStatus,
  type MailHubRouteSummary,
} from '@mg/shared';
import { and, asc, desc, eq, inArray, lte, ne, sql } from 'drizzle-orm';
import {
  MAIL_CALLBACK_BACKOFF_MS,
  MAIL_CALLBACK_MAX_ATTEMPTS,
  MAIL_JOB_BACKOFF_MS,
  MAIL_JOB_HEADER_MAX_VALUE_CHARS,
  MAIL_JOB_MAX_ATTEMPTS,
} from '../../defaults';
import type { WebhookHubDbHandle } from '../db';
import { mailJobs, type MailJobRow } from '../db/mail-jobs-schema';

export const MAIL_JOB_STATUSES = ['queued', 'processing', 'done'] as const;
export type MailJobStatus = (typeof MAIL_JOB_STATUSES)[number];

export const MAIL_JOB_CALLBACK_STATUSES = ['pending', 'delivered', 'abandoned'] as const;
export type MailJobCallbackStatus = (typeof MAIL_JOB_CALLBACK_STATUSES)[number];

/** Headers worth replaying into the audit stage; credentials are never in this list. */
export const MAIL_JOB_HEADER_ALLOWLIST = [
  'content-type',
  'user-agent',
  'x-request-id',
  'x-mg-dispatch-generation',
] as const;

export interface EnqueueMailJobInput {
  event: CanonicalEvent;
  attempt: number;
  receivedAt: string;
  contentType: string | null;
  headers: Record<string, string>;
  nowMs: number;
  /** AES-256-GCM master key used to encrypt the payload and headers at rest. */
  encryptKey: string;
}

/** Binds ciphertext to one job row so a copied blob cannot be decrypted as another job. */
export function mailJobPayloadAad(jobId: string): string {
  return `webhook-hub:mail-job:${jobId}`;
}

/**
 * Keeps only non-sensitive, bounded headers.
 *
 * `authorization`, `cookie` and any other credential header is dropped at the boundary: the audit
 * stage sanitizes what it stores, but the queue must never hold a token in the first place.
 */
export function filterMailJobHeaders(headers: Record<string, string>): Record<string, string> {
  const filtered: Record<string, string> = {};
  for (const name of MAIL_JOB_HEADER_ALLOWLIST) {
    const value = headers[name];
    if (value === undefined) continue;
    filtered[name] = value.slice(0, MAIL_JOB_HEADER_MAX_VALUE_CHARS);
  }
  return filtered;
}

export interface EnqueueMailJobResult {
  job: MailJobRow;
  /** True when this call created the row; false when the same generation was already queued. */
  created: boolean;
}

function parseJson<T>(raw: string, column: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new Error(`Invalid JSON in mail_jobs.${column}`, { cause: err });
  }
}

/**
 * Persists an accepted internal mail event before the HTTP response is written.
 *
 * `(event_id, attempt)` is unique, so a replayed dispatch generation returns the existing row
 * instead of queueing the work twice. A higher generation abandons older pending callbacks: Mail
 * would reject them as stale anyway, and this keeps the retry queue honest after a manual replay.
 */
export function enqueueMailJob(
  handle: WebhookHubDbHandle,
  input: EnqueueMailJobInput,
): EnqueueMailJobResult {
  return handle.client.transaction((): EnqueueMailJobResult => {
    const existing = handle.db
      .select()
      .from(mailJobs)
      .where(and(eq(mailJobs.eventId, input.event.eventId), eq(mailJobs.attempt, input.attempt)))
      .get();
    if (existing) return { job: existing, created: false };

    handle.db
      .update(mailJobs)
      .set({ callbackStatus: 'abandoned', callbackLastError: 'superseded_by_newer_attempt' })
      .where(
        and(
          eq(mailJobs.eventId, input.event.eventId),
          ne(mailJobs.attempt, input.attempt),
          eq(mailJobs.callbackStatus, 'pending'),
        ),
      )
      .run();

    const id = randomUUID();
    const inserted = handle.db
      .insert(mailJobs)
      .values({
        id,
        eventId: input.event.eventId,
        idempotencyKey: input.event.idempotencyKey,
        sourceKey: input.event.sourceKey,
        attempt: input.attempt,
        status: 'queued',
        payloadEnc: encryptSecret(
          JSON.stringify(input.event),
          input.encryptKey,
          mailJobPayloadAad(id),
        ),
        receivedAt: input.receivedAt,
        contentType: input.contentType,
        headersEnc: encryptSecret(
          JSON.stringify(filterMailJobHeaders(input.headers)),
          input.encryptKey,
          mailJobPayloadAad(id),
        ),
        createdAt: input.nowMs,
        updatedAt: input.nowMs,
        nextAttemptAt: input.nowMs,
        routesJson: '[]',
        callbackStatus: 'pending',
      })
      .onConflictDoNothing()
      .returning()
      .all();

    const row =
      inserted[0] ??
      handle.db
        .select()
        .from(mailJobs)
        .where(and(eq(mailJobs.eventId, input.event.eventId), eq(mailJobs.attempt, input.attempt)))
        .get();
    if (!row) throw new Error('Failed to persist internal mail job');
    return { job: row, created: inserted.length > 0 };
  })();
}

/**
 * Persists an already-terminal outcome (today: a duplicate mail body) with its callback armed.
 *
 * A body duplicate never runs the pipeline, but Mail still needs a status, so the row is written
 * `done` immediately and the callback loop delivers it exactly like a processed job. No payload is
 * stored because there is nothing left to replay.
 */
export function enqueueTerminalMailJob(
  handle: WebhookHubDbHandle,
  input: {
    event: CanonicalEvent;
    attempt: number;
    receivedAt: string;
    status: MailHubFinalStatus;
    reason: string | null;
    nowMs: number;
  },
): EnqueueMailJobResult {
  return handle.client.transaction((): EnqueueMailJobResult => {
    const existing = handle.db
      .select()
      .from(mailJobs)
      .where(and(eq(mailJobs.eventId, input.event.eventId), eq(mailJobs.attempt, input.attempt)))
      .get();
    if (existing) return { job: existing, created: false };

    handle.db
      .update(mailJobs)
      .set({ callbackStatus: 'abandoned', callbackLastError: 'superseded_by_newer_attempt' })
      .where(
        and(
          eq(mailJobs.eventId, input.event.eventId),
          ne(mailJobs.attempt, input.attempt),
          eq(mailJobs.callbackStatus, 'pending'),
        ),
      )
      .run();

    const inserted = handle.db
      .insert(mailJobs)
      .values({
        id: randomUUID(),
        eventId: input.event.eventId,
        idempotencyKey: input.event.idempotencyKey,
        sourceKey: input.event.sourceKey,
        attempt: input.attempt,
        status: 'done',
        payloadEnc: null,
        receivedAt: input.receivedAt,
        contentType: null,
        headersEnc: null,
        createdAt: input.nowMs,
        updatedAt: input.nowMs,
        startedAt: input.nowMs,
        finishedAt: input.nowMs,
        nextAttemptAt: input.nowMs,
        routesJson: '[]',
        hubStatus: input.status,
        hubStatusReason: input.reason,
        callbackStatus: 'pending',
        callbackNextAttemptAt: input.nowMs,
      })
      .onConflictDoNothing()
      .returning()
      .all();

    const row =
      inserted[0] ??
      handle.db
        .select()
        .from(mailJobs)
        .where(and(eq(mailJobs.eventId, input.event.eventId), eq(mailJobs.attempt, input.attempt)))
        .get();
    if (!row) throw new Error('Failed to persist terminal internal mail job');
    return { job: row, created: inserted.length > 0 };
  })();
}

/** Requeues jobs interrupted by a crash so restart recovery never strands accepted events. */
export function recoverStaleMailJobs(handle: WebhookHubDbHandle, nowMs: number): number {
  const rows = handle.db
    .update(mailJobs)
    .set({ status: 'queued', nextAttemptAt: nowMs, updatedAt: nowMs })
    .where(eq(mailJobs.status, 'processing'))
    .returning({ id: mailJobs.id })
    .all();
  return rows.length;
}

/** Claims a batch of due jobs atomically; only `queued` rows transition to `processing`. */
export function claimDueMailJobs(
  handle: WebhookHubDbHandle,
  options: { nowMs: number; limit: number },
): MailJobRow[] {
  return handle.client.transaction((): MailJobRow[] => {
    const due = handle.db
      .select({ id: mailJobs.id })
      .from(mailJobs)
      .where(and(eq(mailJobs.status, 'queued'), lte(mailJobs.nextAttemptAt, options.nowMs)))
      .orderBy(asc(mailJobs.nextAttemptAt), asc(mailJobs.createdAt))
      .limit(options.limit)
      .all();
    if (due.length === 0) return [];
    const ids = due.map((row) => row.id);
    handle.db
      .update(mailJobs)
      .set({
        status: 'processing',
        startedAt: options.nowMs,
        updatedAt: options.nowMs,
        attemptCount: sql`${mailJobs.attemptCount} + 1`,
      })
      .where(and(inArray(mailJobs.id, ids), eq(mailJobs.status, 'queued')))
      .run();
    return handle.db
      .select()
      .from(mailJobs)
      .where(and(inArray(mailJobs.id, ids), eq(mailJobs.status, 'processing')))
      .all();
  })();
}

export interface MailJobCompletion {
  hubStatus: MailHubFinalStatus;
  hubStatusReason: string | null;
  routes: MailHubRouteSummary[];
  auditId: string | null;
}

/**
 * Stores the terminal outcome and arms the callback in one transaction: a crash between the two
 * can never leave a finished job with no callback scheduled.
 */
export function completeMailJob(
  handle: WebhookHubDbHandle,
  jobId: string,
  completion: MailJobCompletion,
  nowMs: number,
): void {
  handle.client.transaction(() => {
    handle.db
      .update(mailJobs)
      .set({
        status: 'done',
        finishedAt: nowMs,
        updatedAt: nowMs,
        lastError: null,
        auditId: completion.auditId,
        // Personal data is not needed once processing finished: drop the ciphertext so a finished
        // job can never be replayed into a second dispatch and cannot linger as stored mail content.
        payloadEnc: null,
        headersEnc: null,
        hubStatus: completion.hubStatus,
        hubStatusReason: completion.hubStatusReason,
        routesJson: JSON.stringify(completion.routes),
        callbackStatus: 'pending',
        callbackAttemptCount: 0,
        callbackNextAttemptAt: nowMs,
        callbackLastError: null,
      })
      .where(eq(mailJobs.id, jobId))
      .run();
  })();
}

/**
 * Schedules another processing attempt, or closes the job as `failed` once attempts run out so
 * Mail always receives a terminal status instead of waiting forever.
 */
export function retryMailJob(
  handle: WebhookHubDbHandle,
  job: MailJobRow,
  error: string,
  nowMs: number,
): { exhausted: boolean } {
  const exhausted = job.attemptCount >= MAIL_JOB_MAX_ATTEMPTS;
  if (exhausted) {
    completeMailJob(
      handle,
      job.id,
      {
        hubStatus: 'failed',
        hubStatusReason: error.slice(0, 300),
        routes: [],
        auditId: job.auditId,
      },
      nowMs,
    );
    return { exhausted: true };
  }
  const delay =
    MAIL_JOB_BACKOFF_MS[Math.min(job.attemptCount - 1, MAIL_JOB_BACKOFF_MS.length - 1)] ??
    MAIL_JOB_BACKOFF_MS[0];
  handle.db
    .update(mailJobs)
    .set({
      status: 'queued',
      nextAttemptAt: nowMs + delay,
      updatedAt: nowMs,
      lastError: error.slice(0, 500),
    })
    .where(eq(mailJobs.id, job.id))
    .run();
  return { exhausted: false };
}

export function findMailJobByEvent(
  handle: WebhookHubDbHandle,
  eventId: string,
  attempt: number,
): MailJobRow | undefined {
  return handle.db
    .select()
    .from(mailJobs)
    .where(and(eq(mailJobs.eventId, eventId), eq(mailJobs.attempt, attempt)))
    .get();
}

export function listPendingCallbacks(
  handle: WebhookHubDbHandle,
  options: { nowMs: number; limit: number },
): MailJobRow[] {
  return handle.db
    .select()
    .from(mailJobs)
    .where(
      and(
        eq(mailJobs.callbackStatus, 'pending'),
        eq(mailJobs.status, 'done'),
        lte(mailJobs.callbackNextAttemptAt, options.nowMs),
      ),
    )
    .orderBy(asc(mailJobs.callbackNextAttemptAt), asc(mailJobs.finishedAt))
    .limit(options.limit)
    .all();
}

export function markCallbackDelivered(
  handle: WebhookHubDbHandle,
  jobId: string,
  nowMs: number,
): void {
  handle.db
    .update(mailJobs)
    .set({
      callbackStatus: 'delivered',
      callbackCompletedAt: nowMs,
      callbackLastError: null,
      updatedAt: nowMs,
    })
    .where(eq(mailJobs.id, jobId))
    .run();
}

export function rescheduleCallback(
  handle: WebhookHubDbHandle,
  job: MailJobRow,
  error: string,
  nowMs: number,
): { abandoned: boolean } {
  const attempts = job.callbackAttemptCount + 1;
  if (attempts >= MAIL_CALLBACK_MAX_ATTEMPTS) {
    handle.db
      .update(mailJobs)
      .set({
        callbackStatus: 'abandoned',
        callbackAttemptCount: attempts,
        callbackLastError: error.slice(0, 500),
        updatedAt: nowMs,
      })
      .where(eq(mailJobs.id, job.id))
      .run();
    return { abandoned: true };
  }
  const delay =
    MAIL_CALLBACK_BACKOFF_MS[Math.min(attempts - 1, MAIL_CALLBACK_BACKOFF_MS.length - 1)] ??
    MAIL_CALLBACK_BACKOFF_MS[0];
  handle.db
    .update(mailJobs)
    .set({
      callbackAttemptCount: attempts,
      callbackNextAttemptAt: nowMs + delay,
      callbackLastError: error.slice(0, 500),
      updatedAt: nowMs,
    })
    .where(eq(mailJobs.id, job.id))
    .run();
  return { abandoned: false };
}

/** Closes a callback permanently after a protocol-level rejection that retrying cannot fix. */
export function abandonCallback(
  handle: WebhookHubDbHandle,
  jobId: string,
  error: string,
  nowMs: number,
): void {
  handle.db
    .update(mailJobs)
    .set({
      callbackStatus: 'abandoned',
      callbackLastError: error.slice(0, 500),
      updatedAt: nowMs,
    })
    .where(eq(mailJobs.id, jobId))
    .run();
}

/** Re-arms a callback that was abandoned, used when Mail asks again for the same generation. */
export function rearmCallback(handle: WebhookHubDbHandle, jobId: string, nowMs: number): void {
  handle.db
    .update(mailJobs)
    .set({
      callbackStatus: 'pending',
      callbackAttemptCount: 0,
      callbackNextAttemptAt: nowMs,
      callbackLastError: null,
      updatedAt: nowMs,
    })
    .where(and(eq(mailJobs.id, jobId), eq(mailJobs.status, 'done')))
    .run();
}

export function countMailJobs(handle: WebhookHubDbHandle): {
  queued: number;
  processing: number;
  failed: number;
  callbacksPending: number;
} {
  const rows = handle.db
    .select({ status: mailJobs.status, count: sql<number>`count(*)` })
    .from(mailJobs)
    .groupBy(mailJobs.status)
    .all();
  const byStatus: Record<string, number> = {};
  for (const row of rows) byStatus[row.status] = Number(row.count);
  const pending = handle.db
    .select({ count: sql<number>`count(*)` })
    .from(mailJobs)
    .where(and(eq(mailJobs.callbackStatus, 'pending'), eq(mailJobs.status, 'done')))
    .get();
  const failed = handle.db
    .select({ count: sql<number>`count(*)` })
    .from(mailJobs)
    .where(and(eq(mailJobs.hubStatus, 'failed'), eq(mailJobs.status, 'done')))
    .get();
  return {
    queued: byStatus.queued ?? 0,
    processing: byStatus.processing ?? 0,
    failed: Number(failed?.count ?? 0),
    callbacksPending: Number(pending?.count ?? 0),
  };
}

/**
 * Decrypts the accepted event. Also returns the serialized form so the pipeline can be given the
 * exact bytes that arrived (internal mail retention and Dry-Run replay both expect a raw body).
 */
export function readMailJobPayload(
  job: MailJobRow,
  encryptKey: string,
): { event: CanonicalEvent; rawBody: Buffer } {
  if (!job.payloadEnc) {
    throw new Error(`Mail job ${job.id} has no payload; it already reached a terminal state`);
  }
  const serialized = decryptSecret(job.payloadEnc, encryptKey, mailJobPayloadAad(job.id));
  return {
    event: parseJson<CanonicalEvent>(serialized, 'payload_enc'),
    rawBody: Buffer.from(serialized, 'utf8'),
  };
}

export function readMailJobRoutes(job: MailJobRow): MailHubRouteSummary[] {
  return parseJson<MailHubRouteSummary[]>(job.routesJson, 'routes_json');
}

export function readMailJobHeaders(job: MailJobRow, encryptKey: string): Record<string, string> {
  if (!job.headersEnc) return {};
  return parseJson<Record<string, string>>(
    decryptSecret(job.headersEnc, encryptKey, mailJobPayloadAad(job.id)),
    'headers_enc',
  );
}

/** Marks jobs whose callback was abandoned because Mail is unreachable; used by admin reporting. */
export function listMailJobFailures(handle: WebhookHubDbHandle, limit: number): MailJobRow[] {
  return handle.db
    .select()
    .from(mailJobs)
    .where(eq(mailJobs.callbackStatus, 'abandoned'))
    .orderBy(asc(mailJobs.createdAt))
    .limit(limit)
    .all();
}

/** Returns the latest mail job row for an internal event ID, if retained. */
export function findMailJobByEventId(
  handle: WebhookHubDbHandle,
  eventId: string,
): MailJobRow | undefined {
  return handle.db
    .select()
    .from(mailJobs)
    .where(eq(mailJobs.eventId, eventId))
    .orderBy(desc(mailJobs.attempt), desc(mailJobs.createdAt))
    .get();
}

export function deleteFinishedMailJobs(
  handle: WebhookHubDbHandle,
  options: { beforeMs: number },
): void {
  handle.db
    .delete(mailJobs)
    .where(
      and(
        eq(mailJobs.status, 'done'),
        inArray(mailJobs.callbackStatus, ['delivered', 'abandoned']),
        lte(mailJobs.finishedAt, options.beforeMs),
      ),
    )
    .run();
}
