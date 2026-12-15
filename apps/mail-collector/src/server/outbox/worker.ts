import {
  MAIL_DISPATCH_GENERATION_HEADER,
  createSilentLogger,
  eventIngestAcceptedResponseSchema,
  type ServiceLogger,
} from '@mg/shared';
import { and, asc, eq, inArray, lte } from 'drizzle-orm';
import { MAIL_DIAGNOSTICS_LIMITS, MAIL_OUTBOX_DEFAULTS, MAIL_OUTBOX_LIMITS } from '../../defaults';
import { pushOutbox, type MailCollectorDbHandle, type PushOutboxRow } from '../db';
import {
  clearHubStatus,
  isReplayable,
  markHubLegacyAccepted,
  markHubProcessing,
  reserveDispatchAttempt,
} from './status';

export const OUTBOX_STATUSES = ['pending', 'processing', 'delivered', 'failed'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HubDeliveryConfig {
  baseUrl: string;
  token: string;
}

export interface PushOutboxWorkerOptions {
  db: MailCollectorDbHandle;
  resolveHubConfig: () => HubDeliveryConfig;
  fetchImpl?: FetchLike;
  now?: () => number;
  pollIntervalMs?: number;
  batchSize?: number;
  backoffScheduleMs?: readonly number[];
  requestTimeoutMs?: number;
  logger?: ServiceLogger;
}

export interface RedriveFilter {
  ids?: readonly string[];
  status?: OutboxStatus;
  limit?: number;
}

export interface RedriveBatchResult {
  redrivenCount: number;
  ids: string[];
  /** Selected rows that were not eligible (still pending, or a successful Hub outcome). */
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

export type SingleRedriveOutcome =
  | { ok: true; job: PushOutboxRow }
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

/**
 * Drains the local `push_outbox` into Webhook Hub `POST /internal/v1/events` with Bearer auth.
 * Network/5xx failures back off exponentially; permanent 4xx failures park the row as `failed`
 * until an operator fixes settings and redrives it.
 */
export class PushOutboxWorker {
  private readonly db: MailCollectorDbHandle;
  private readonly resolveHubConfig: () => HubDeliveryConfig;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly backoffScheduleMs: readonly number[];
  private readonly requestTimeoutMs: number;
  private readonly logger: ServiceLogger;
  private timer: ReturnType<typeof setInterval> | null = null;
  private drainPromise: Promise<number> | null = null;
  private pendingKick = false;
  private stopped = false;
  private readonly activeControllers = new Set<AbortController>();

  constructor(options: PushOutboxWorkerOptions) {
    this.db = options.db;
    this.resolveHubConfig = options.resolveHubConfig;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.pollIntervalMs = options.pollIntervalMs ?? MAIL_OUTBOX_DEFAULTS.pollIntervalMs;
    this.batchSize = options.batchSize ?? MAIL_OUTBOX_DEFAULTS.batchSize;
    this.backoffScheduleMs = options.backoffScheduleMs ?? MAIL_OUTBOX_DEFAULTS.backoffScheduleMs;
    this.requestTimeoutMs = options.requestTimeoutMs ?? MAIL_OUTBOX_DEFAULTS.requestTimeoutMs;
    this.logger = options.logger ?? createSilentLogger('mail-collector');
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
    for (const controller of this.activeControllers) {
      controller.abort();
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
   * Replays one outbox row.
   *
   * Replay bumps the dispatch generation and clears the Hub outcome, so the Hub treats it as a new
   * dispatch and any callback from the previous generation is rejected as stale by Mail itself.
   */
  redriveJob(jobId: string): SingleRedriveOutcome {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const outcome = this.db.client.transaction((): SingleRedriveOutcome => {
      const existing = this.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, jobId)).get();
      if (!existing) return { ok: false, reason: 'not_found' };
      if (!isReplayable(existing)) {
        return { ok: false, reason: 'invalid_status', currentStatus: existing.status };
      }
      this.db.db
        .update(pushOutbox)
        .set({
          status: 'pending',
          dispatchAttempt: existing.dispatchAttempt + 1,
          attemptCount: 0,
          nextAttemptAt: nowMs,
          lastError: null,
          lastStatusCode: null,
          hubStatus: null,
          hubStatusReason: null,
          hubRoutesJson: null,
          hubUpdatedAt: null,
          hubAttempt: null,
          deliveredAt: null,
          updatedAt: nowIso,
        })
        .where(eq(pushOutbox.id, jobId))
        .run();
      const updated = this.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, jobId)).get();
      return { ok: true, job: updated ?? existing };
    })();
    if (outcome.ok) this.kick();
    return outcome;
  }

  /**
   * Replays every eligible row in the filter. Ineligible selections are reported back instead of
   * being silently redriven, so a "select all" action can span statuses safely.
   */
  redriveBatch(filter?: RedriveFilter): RedriveBatchResult {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const limit = Math.max(
      1,
      Math.min(
        filter?.limit ?? MAIL_OUTBOX_DEFAULTS.redriveBatchLimit,
        MAIL_OUTBOX_LIMITS.redriveBatchLimitMax,
      ),
    );
    const result = this.db.client.transaction((): RedriveBatchResult => {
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
      const eligible = rows.filter(isReplayable);
      const skippedIds = rows.filter((row) => !isReplayable(row)).map((row) => row.id);
      if (eligible.length === 0) return { redrivenCount: 0, ids: [], skippedIds };
      const ids = eligible.map((row) => row.id);
      for (const row of eligible) {
        this.db.db
          .update(pushOutbox)
          .set({
            status: 'pending',
            dispatchAttempt: row.dispatchAttempt + 1,
            attemptCount: 0,
            nextAttemptAt: nowMs,
            lastError: null,
            lastStatusCode: null,
            hubStatus: null,
            hubStatusReason: null,
            hubRoutesJson: null,
            hubUpdatedAt: null,
            hubAttempt: null,
            deliveredAt: null,
            updatedAt: nowIso,
          })
          .where(eq(pushOutbox.id, row.id))
          .run();
      }
      return { redrivenCount: ids.length, ids, skippedIds };
    })();
    if (result.redrivenCount > 0) this.kick();
    return result;
  }

  /** Deletes only rows whose transport finished; in-flight rows are reported as skipped. */
  purge(filter?: PurgeFilter): PurgeResult {
    const status = filter?.status;
    const conditions = status
      ? [eq(pushOutbox.status, status)]
      : [inArray(pushOutbox.status, ['delivered', 'failed'])];
    if (filter?.ids && filter.ids.length > 0) {
      conditions.push(inArray(pushOutbox.id, [...filter.ids]));
    }
    const rows = this.db.db
      .select({ id: pushOutbox.id, status: pushOutbox.status })
      .from(pushOutbox)
      .where(and(...conditions))
      .all();
    const ids = rows
      .filter((row) => row.status === 'delivered' || row.status === 'failed')
      .map((row) => row.id);
    const skippedIds = rows.filter((row) => !ids.includes(row.id)).map((row) => row.id);
    if (ids.length === 0) return { purgedCount: 0, ids: [], skippedIds };
    this.db.db.delete(pushOutbox).where(inArray(pushOutbox.id, ids)).run();
    return { purgedCount: ids.length, ids, skippedIds };
  }

  private claimDueBatch(): PushOutboxRow[] {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    return this.db.client.transaction((): PushOutboxRow[] => {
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
  }

  private async executeJob(job: PushOutboxRow): Promise<void> {
    const config = this.resolveHubConfig();
    // Reserve the generation before the request leaves: a Hub callback can arrive before Mail has
    // read the ACK, and it must match this row instead of looking like a future generation.
    reserveDispatchAttempt(this.db, job.id, this.now());
    const controller = new AbortController();
    this.activeControllers.add(controller);
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    try {
      const response = await this.fetchImpl(
        `${config.baseUrl.replace(/\/+$/, '')}/internal/v1/events`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${config.token}`,
            'content-type': 'application/json',
            accept: 'application/json',
            [MAIL_DISPATCH_GENERATION_HEADER]: String(job.dispatchAttempt),
          },
          body: job.payloadJson,
          signal: controller.signal,
        },
      );

      if (response.ok) {
        const accepted = await this.parseIngestResponse(response);
        this.markDelivered(job.id, response.status);
        // A current Hub promises a callback; a legacy Hub answers with the original shape only.
        // Recording the distinction keeps the UI from showing "awaiting status" forever.
        if (accepted.callbackPending) {
          markHubProcessing(this.db, job.id, job.dispatchAttempt, this.now());
        } else {
          markHubLegacyAccepted(this.db, job.id, job.dispatchAttempt, this.now());
        }
        return;
      }

      const bodyText = await response.text().catch(() => '');
      const detail = bodyText.trim().slice(0, MAIL_DIAGNOSTICS_LIMITS.detailMaxChars);
      if (isRetryableStatus(response.status)) {
        this.markRetry(
          job,
          `Hub responded ${response.status}${detail ? `: ${detail}` : ''}`,
          response.status,
        );
        return;
      }
      this.markFailed(
        job,
        `Hub rejected event with ${response.status}${detail ? `: ${detail}` : ''}`,
        response.status,
      );
    } catch (err) {
      if (this.stopped) {
        this.requeueInterruptedJob(job.id);
        return;
      }
      this.markRetry(job, describeError(err), null);
    } finally {
      clearTimeout(timer);
      this.activeControllers.delete(controller);
    }
  }

  /**
   * Reads the ingest acknowledgement. A body that is not JSON, or a legacy-shaped body without the
   * async extras, is treated as "no callback coming" so the row never waits on a status forever.
   */
  private async parseIngestResponse(response: Response): Promise<{ callbackPending: boolean }> {
    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      return { callbackPending: false };
    }
    const parsed = eventIngestAcceptedResponseSchema.safeParse(raw);
    if (!parsed.success) {
      this.logger.warn('outbox', 'Hub accepted event with an unexpected response shape', {
        status: response.status,
      });
      return { callbackPending: false };
    }
    return { callbackPending: parsed.data.callbackPending };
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
    this.logger.error('outbox', 'Hub permanently rejected event', {
      outboxId: job.id,
      statusCode,
      error: message,
    });
  }
}
