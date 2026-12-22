import {
  CANONICAL_EVENT_SCHEMA_VERSION,
  MAIL_DISPATCH_GENERATION_HEADER,
  createSilentLogger,
  eventIngestAcceptedResponseSchema,
  mailOutboxStatusSchema,
  type MailHubOutcome,
  type ServiceLogger,
} from '@mg/shared';
import { and, asc, eq, inArray, lte } from 'drizzle-orm';
import { MAIL_DIAGNOSTICS_LIMITS, MAIL_OUTBOX_DEFAULTS, MAIL_OUTBOX_LIMITS } from '../defaults';
import { pushOutbox, type MailCollectorDbHandle, type PushOutboxRow } from '../db';
import {
  applyHubStatus,
  clearHubStatus,
  isPurgeable,
  isRetryable,
  markHubLegacyAccepted,
  reserveDispatchAttempt,
  retryModeFor,
  type OutboxRetryMode,
} from './status';

export const OUTBOX_STATUSES = mailOutboxStatusSchema.options;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export interface HubDeliveryInput {
  payloadJson: string;
  generation: number;
  contentType: string | null;
  headers: Record<string, string>;
}

export interface HubDeliveryResult {
  status: number;
  body: unknown;
}

/** In-process hub ingestion seam; production wires this directly to the hub runtime. */
export type DeliverToHub = (input: HubDeliveryInput) => Promise<HubDeliveryResult>;

export interface PushOutboxWorkerOptions {
  db: MailCollectorDbHandle;
  deliverToHub: DeliverToHub;
  now?: () => number;
  pollIntervalMs?: number;
  batchSize?: number;
  backoffScheduleMs?: readonly number[];
  maxAttemptCount?: number;
  logger?: ServiceLogger;
  onOutboxChange?: (ids: string[]) => void;
}

export interface RetryFilter {
  ids?: readonly string[];
  status?: OutboxStatus;
  limit?: number;
}

export interface RetryBatchResult {
  retriedCount: number;
  ids: string[];
  /** Rows pulled forward without a new dispatch generation, so the Hub deduplicates them. */
  immediateIds: string[];
  /** Rows replayed with a new dispatch generation. */
  replayIds: string[];
  /** Selected rows that were not eligible (in flight, or a successful Hub outcome). */
  skippedIds: string[];
}

export interface PurgeFilter {
  ids?: readonly string[];
  status?: OutboxStatus;
}

export interface PurgeResult {
  purgedCount: number;
  ids: string[];
  skippedIds: string[];
}

export type SingleRetryOutcome =
  | { ok: true; job: PushOutboxRow; mode: OutboxRetryMode }
  | { ok: false; reason: 'not_found' | 'invalid_status'; currentStatus?: string };

const PERMANENT_FAILURE_STATUSES: Record<number, true> = {
  400: true,
  401: true,
  403: true,
  404: true,
  405: true,
  409: true,
  410: true,
  413: true,
  415: true,
  422: true,
};

function isRetryableStatus(status: number): boolean {
  if (PERMANENT_FAILURE_STATUSES[status] === true) return false;
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function describeError(err: unknown): string {
  const max = MAIL_DIAGNOSTICS_LIMITS.errorMessageMaxChars;
  if (err instanceof Error) return err.message.replace(/\s+/g, ' ').trim().slice(0, max);
  return String(err).slice(0, max);
}

function describeHubBody(body: unknown): string {
  if (body === undefined || body === null) return '';
  if (typeof body === 'string') return body.trim();
  if (body !== null && typeof body === 'object' && 'error' in body) {
    const error = body.error;
    if (typeof error === 'string') return error.trim();
  }
  try {
    return JSON.stringify(body);
  } catch {
    return '';
  }
}

/**
 * Drains the local `push_outbox` into the in-process Webhook Hub. Transport/5xx failures back off
 * exponentially up to `maxAttemptCount`; permanent 4xx failures park the row as `failed`
 * immediately. Either way an operator can retry the row from the console.
 */
export class PushOutboxWorker {
  private readonly db: MailCollectorDbHandle;
  private readonly deliverToHub: DeliverToHub;
  private readonly now: () => number;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly backoffScheduleMs: readonly number[];
  readonly maxAttemptCount: number;
  private readonly logger: ServiceLogger;
  private readonly onOutboxChange: ((ids: string[]) => void) | undefined;
  private timer: ReturnType<typeof setInterval> | null = null;
  private drainPromise: Promise<number> | null = null;
  private pendingKick = false;
  private stopped = false;

  constructor(options: PushOutboxWorkerOptions) {
    this.db = options.db;
    this.deliverToHub = options.deliverToHub;
    this.now = options.now ?? (() => Date.now());
    this.pollIntervalMs = options.pollIntervalMs ?? MAIL_OUTBOX_DEFAULTS.pollIntervalMs;
    this.batchSize = options.batchSize ?? MAIL_OUTBOX_DEFAULTS.batchSize;
    this.backoffScheduleMs = options.backoffScheduleMs ?? MAIL_OUTBOX_DEFAULTS.backoffScheduleMs;
    this.maxAttemptCount = options.maxAttemptCount ?? MAIL_OUTBOX_DEFAULTS.maxAttemptCount;
    this.logger = options.logger ?? createSilentLogger('mail-collector');
    this.onOutboxChange = options.onOutboxChange;
  }

  recoverStaleProcessingJobs(): number {
    const nowMs = this.now();
    const stale = this.db.db
      .select({ id: pushOutbox.id })
      .from(pushOutbox)
      .where(eq(pushOutbox.status, 'processing'))
      .all();
    if (stale.length === 0) return 0;

    this.db.db
      .update(pushOutbox)
      .set({
        status: 'pending',
        nextAttemptAt: nowMs,
        updatedAt: new Date(nowMs).toISOString(),
      })
      .where(eq(pushOutbox.status, 'processing'))
      .run();
    this.onOutboxChange?.(stale.map((row) => row.id));
    return stale.length;
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.recoverStaleProcessingJobs();
    this.timer = setInterval(() => {
      this.kick();
    }, this.pollIntervalMs);
    this.kick();
  }

  kick(): void {
    if (this.stopped) return;
    if (this.drainPromise) {
      this.pendingKick = true;
      return;
    }
    this.drainPromise = this.processOnce().finally(() => {
      this.drainPromise = null;
      if (this.pendingKick && !this.stopped) {
        this.pendingKick = false;
        this.kick();
      }
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.pendingKick = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.drainPromise) {
      await this.drainPromise;
    }
  }

  async flush(): Promise<void> {
    while (this.drainPromise) {
      await this.drainPromise;
    }
    if (!this.stopped) {
      await this.processOnce();
    }
  }

  /**
   * Claims and delivers all due outbox rows. Returns the number of delivery attempts executed.
   */
  async processOnce(): Promise<number> {
    let attempts = 0;
    while (!this.stopped) {
      const claimed = this.claimDueBatch();
      if (claimed.length === 0) break;
      for (const job of claimed) {
        if (this.stopped) {
          this.requeueInterruptedJob(job.id);
          continue;
        }
        await this.executeJob(job);
        attempts += 1;
      }
    }
    return attempts;
  }

  /**
   * Retries one outbox row now.
   *
   * A queued row is pulled forward: only its due time moves, so the dispatch generation and
   * idempotency key stay untouched and the Hub deduplicates the extra delivery. A settled row is
   * replayed instead, which bumps the generation and clears the Hub outcome so the Hub treats it
   * as a new dispatch and any callback from the previous generation is rejected as stale.
   */
  retryJob(jobId: string): SingleRetryOutcome {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const outcome = this.db.client.transaction((): SingleRetryOutcome => {
      const existing = this.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, jobId)).get();
      if (!existing) return { ok: false, reason: 'not_found' };
      const mode = retryModeFor(existing);
      if (mode === null) {
        return { ok: false, reason: 'invalid_status', currentStatus: existing.status };
      }
      this.db.db
        .update(pushOutbox)
        .set({
          status: 'pending',
          ...(mode === 'replay'
            ? {
                dispatchAttempt: existing.dispatchAttempt + 1,
                attemptCount: 0,
                lastError: null,
                lastStatusCode: null,
                hubStatus: null,
                hubStatusReason: null,
                hubRoutesJson: null,
                hubUpdatedAt: null,
                hubAttempt: null,
                deliveredAt: null,
              }
            : {}),
          nextAttemptAt: nowMs,
          updatedAt: nowIso,
        })
        .where(eq(pushOutbox.id, jobId))
        .run();
      const updated = this.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, jobId)).get();
      return { ok: true, job: updated ?? existing, mode };
    })();
    if (outcome.ok) {
      this.onOutboxChange?.([jobId]);
      this.kick();
    }
    return outcome;
  }

  /**
   * Retries every eligible row in the filter. Ineligible selections are reported back instead of
   * being silently retried, so a "select all" action can span statuses safely.
   */
  retryBatch(filter?: RetryFilter): RetryBatchResult {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const limit = Math.max(
      1,
      Math.min(
        filter?.limit ?? MAIL_OUTBOX_DEFAULTS.retryBatchLimit,
        MAIL_OUTBOX_LIMITS.retryBatchLimitMax,
      ),
    );
    const result = this.db.client.transaction((): RetryBatchResult => {
      const conditions = [];
      if (filter?.status) conditions.push(eq(pushOutbox.status, filter.status));
      if (filter?.ids && filter.ids.length > 0) {
        conditions.push(inArray(pushOutbox.id, [...filter.ids]));
      }
      const rows = this.db.db
        .select()
        .from(pushOutbox)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(asc(pushOutbox.createdAt))
        .limit(limit)
        .all();
      const eligible = rows.filter(isRetryable);
      const skippedIds = rows.filter((row) => !isRetryable(row)).map((row) => row.id);
      if (eligible.length === 0) {
        return {
          retriedCount: 0,
          ids: [],
          immediateIds: [],
          replayIds: [],
          skippedIds,
        };
      }
      const immediateIds: string[] = [];
      const replayIds: string[] = [];
      for (const row of eligible) {
        const replay = retryModeFor(row) === 'replay';
        (replay ? replayIds : immediateIds).push(row.id);
        this.db.db
          .update(pushOutbox)
          .set({
            status: 'pending',
            ...(replay
              ? {
                  dispatchAttempt: row.dispatchAttempt + 1,
                  attemptCount: 0,
                  lastError: null,
                  lastStatusCode: null,
                  hubStatus: null,
                  hubStatusReason: null,
                  hubRoutesJson: null,
                  hubUpdatedAt: null,
                  hubAttempt: null,
                  deliveredAt: null,
                }
              : {}),
            nextAttemptAt: nowMs,
            updatedAt: nowIso,
          })
          .where(eq(pushOutbox.id, row.id))
          .run();
      }
      return {
        retriedCount: eligible.length,
        ids: eligible.map((row) => row.id),
        immediateIds,
        replayIds,
        skippedIds,
      };
    })();
    if (result.retriedCount > 0) {
      this.onOutboxChange?.(result.ids);
      this.kick();
    }
    return result;
  }

  /** Explicitly selected pending jobs can be cancelled. General cleanup keeps queued mail. */
  purge(filter?: PurgeFilter): PurgeResult {
    const conditions = [];
    if (filter?.status) conditions.push(eq(pushOutbox.status, filter.status));
    else if (!filter?.ids) {
      conditions.push(inArray(pushOutbox.status, ['delivered', 'failed']));
    }
    if (filter?.ids) {
      conditions.push(inArray(pushOutbox.id, [...filter.ids]));
    }
    const selection = and(...conditions);
    const result = this.db.client
      .transaction(() => {
        const rows = this.db.db
          .select({ id: pushOutbox.id, status: pushOutbox.status })
          .from(pushOutbox)
          .where(selection)
          .all();
        const ids = rows.filter(isPurgeable).map((row) => row.id);
        const skippedIds = rows.filter((row) => !isPurgeable(row)).map((row) => row.id);
        if (ids.length === 0) return { purgedCount: 0, ids: [], skippedIds };
        this.db.db.delete(pushOutbox).where(inArray(pushOutbox.id, ids)).run();
        return { purgedCount: ids.length, ids, skippedIds };
      })
      .immediate();
    if (result.purgedCount > 0) this.onOutboxChange?.(result.ids);
    return result;
  }

  private claimDueBatch(): PushOutboxRow[] {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const claimed = this.db.client.transaction((): PushOutboxRow[] => {
      const due = this.db.db
        .select({ id: pushOutbox.id })
        .from(pushOutbox)
        .where(and(eq(pushOutbox.status, 'pending'), lte(pushOutbox.nextAttemptAt, nowMs)))
        .orderBy(asc(pushOutbox.nextAttemptAt), asc(pushOutbox.createdAt))
        .limit(this.batchSize)
        .all();
      if (due.length === 0) return [];
      const ids = due.map((row) => row.id);
      this.db.db
        .update(pushOutbox)
        .set({ status: 'processing', updatedAt: nowIso })
        .where(and(inArray(pushOutbox.id, ids), eq(pushOutbox.status, 'pending')))
        .run();
      return this.db.db
        .select()
        .from(pushOutbox)
        .where(and(inArray(pushOutbox.id, ids), eq(pushOutbox.status, 'processing')))
        .all();
    })();
    if (claimed.length > 0) this.onOutboxChange?.(claimed.map((row) => row.id));
    return claimed;
  }

  private requeueInterruptedJob(jobId: string): void {
    const nowMs = this.now();
    this.db.db
      .update(pushOutbox)
      .set({
        status: 'pending',
        nextAttemptAt: nowMs,
        updatedAt: new Date(nowMs).toISOString(),
      })
      .where(and(eq(pushOutbox.id, jobId), eq(pushOutbox.status, 'processing')))
      .run();
    this.onOutboxChange?.([jobId]);
  }

  private async executeJob(job: PushOutboxRow): Promise<void> {
    // Reserve the generation before the call leaves: a Hub callback can arrive before Mail has
    // read the acknowledgement, and it must match this row instead of looking like a future one.
    reserveDispatchAttempt(this.db, job.id, this.now());
    try {
      const result = await this.deliverToHub({
        payloadJson: job.payloadJson,
        generation: job.dispatchAttempt,
        contentType: 'application/json',
        headers: { [MAIL_DISPATCH_GENERATION_HEADER]: String(job.dispatchAttempt) },
      });

      if (result.status >= 200 && result.status < 300) {
        const accepted = this.parseIngestResponse(result.body, result.status);
        this.markDelivered(job.id, result.status);
        if (accepted.hubOutcome) {
          applyHubStatus(
            this.db,
            {
              schemaVersion: CANONICAL_EVENT_SCHEMA_VERSION,
              eventId: job.eventId,
              idempotencyKey: job.idempotencyKey,
              attempt: job.dispatchAttempt,
              ...accepted.hubOutcome,
            },
            this.now(),
          );
        } else {
          markHubLegacyAccepted(this.db, job.id, job.dispatchAttempt, this.now());
        }
        this.onOutboxChange?.([job.id]);
        return;
      }

      const detail = describeHubBody(result.body).slice(0, MAIL_DIAGNOSTICS_LIMITS.detailMaxChars);
      if (isRetryableStatus(result.status)) {
        this.markRetry(
          job,
          `Hub responded ${result.status}${detail ? `: ${detail}` : ''}`,
          result.status,
        );
        return;
      }
      this.markFailed(
        job,
        `Hub rejected event with ${result.status}${detail ? `: ${detail}` : ''}`,
        result.status,
      );
    } catch (err) {
      if (this.stopped) {
        this.requeueInterruptedJob(job.id);
        return;
      }
      this.markRetry(job, describeError(err), null);
    }
  }

  /** Reads the ingest acknowledgement and extracts any direct terminal Hub outcome. */
  private parseIngestResponse(raw: unknown, status: number): { hubOutcome?: MailHubOutcome } {
    const parsed = eventIngestAcceptedResponseSchema.safeParse(raw);
    if (!parsed.success) {
      this.logger.warn('outbox', 'Hub accepted event with an unexpected response shape', {
        status,
      });
      return {};
    }
    return parsed.data.hubOutcome ? { hubOutcome: parsed.data.hubOutcome } : {};
  }

  private markDelivered(jobId: string, statusCode: number): void {
    const nowIso = new Date(this.now()).toISOString();
    this.db.db
      .update(pushOutbox)
      .set({
        status: 'delivered',
        lastError: null,
        lastStatusCode: statusCode,
        deliveredAt: nowIso,
        updatedAt: nowIso,
      })
      .where(eq(pushOutbox.id, jobId))
      .run();
  }

  private markRetry(job: PushOutboxRow, message: string, statusCode: number | null): void {
    const nowMs = this.now();
    const attemptCount = job.attemptCount + 1;
    // The cap is judged on the attempt that just failed, never before trying: a row that already
    // exceeded the cap (an older build, a lowered setting) still gets this attempt.
    if (attemptCount >= this.maxAttemptCount) {
      this.markFailed(job, message, statusCode);
      this.logger.error('outbox', 'Hub delivery attempts exhausted', {
        outboxId: job.id,
        attemptCount,
        maxAttemptCount: this.maxAttemptCount,
        statusCode,
        error: message,
      });
      return;
    }
    const delay =
      this.backoffScheduleMs[
        Math.min(job.attemptCount, Math.max(0, this.backoffScheduleMs.length - 1))
      ] ?? MAIL_OUTBOX_DEFAULTS.retryFallbackDelayMs;
    this.db.db
      .update(pushOutbox)
      .set({
        status: 'pending',
        attemptCount,
        nextAttemptAt: nowMs + delay,
        lastError: message.slice(0, MAIL_DIAGNOSTICS_LIMITS.errorMessageMaxChars),
        lastStatusCode: statusCode,
        updatedAt: new Date(nowMs).toISOString(),
      })
      .where(eq(pushOutbox.id, job.id))
      .run();
    clearHubStatus(this.db, job.id, nowMs);
    this.onOutboxChange?.([job.id]);
    this.logger.warn('outbox', 'Hub delivery failed; retry scheduled', {
      outboxId: job.id,
      attemptCount,
      retryInMs: delay,
      statusCode,
      error: message,
    });
  }

  private markFailed(job: PushOutboxRow, message: string, statusCode: number | null): void {
    const nowMs = this.now();
    this.db.db
      .update(pushOutbox)
      .set({
        status: 'failed',
        attemptCount: job.attemptCount + 1,
        lastError: message.slice(0, MAIL_DIAGNOSTICS_LIMITS.errorMessageMaxChars),
        lastStatusCode: statusCode,
        updatedAt: new Date(nowMs).toISOString(),
      })
      .where(eq(pushOutbox.id, job.id))
      .run();
    clearHubStatus(this.db, job.id, nowMs);
    this.onOutboxChange?.([job.id]);
    this.logger.error('outbox', 'Hub permanently rejected event', {
      outboxId: job.id,
      statusCode,
      error: message,
    });
  }
}
