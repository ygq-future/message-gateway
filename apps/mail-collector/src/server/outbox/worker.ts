import { createSilentLogger, eventIngestResponseSchema, type ServiceLogger } from '@mg/shared';
import { and, asc, eq, inArray, lte } from 'drizzle-orm';
import { pushOutbox, type MailCollectorDbHandle, type PushOutboxRow } from '../db';

export const OUTBOX_BACKOFF_SCHEDULE_MS = [5_000, 15_000, 60_000, 300_000, 900_000] as const;
export const DEFAULT_OUTBOX_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_OUTBOX_BATCH_SIZE = 20;
export const DEFAULT_OUTBOX_REQUEST_TIMEOUT_MS = 10_000;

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
}

export interface PurgeFilter {
  ids?: readonly string[];
  status?: OutboxStatus;
}

export interface PurgeResult {
  purgedCount: number;
  ids: string[];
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
  if (err instanceof Error) return err.message.replace(/\s+/g, ' ').trim().slice(0, 500);
  return String(err).slice(0, 500);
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
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_OUTBOX_POLL_INTERVAL_MS;
    this.batchSize = options.batchSize ?? DEFAULT_OUTBOX_BATCH_SIZE;
    this.backoffScheduleMs = options.backoffScheduleMs ?? OUTBOX_BACKOFF_SCHEDULE_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_OUTBOX_REQUEST_TIMEOUT_MS;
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

  redriveJob(jobId: string): SingleRedriveOutcome {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const outcome = this.db.client.transaction((): SingleRedriveOutcome => {
      const existing = this.db.db.select().from(pushOutbox).where(eq(pushOutbox.id, jobId)).get();
      if (!existing) return { ok: false, reason: 'not_found' };
      if (existing.status !== 'failed') {
        return { ok: false, reason: 'invalid_status', currentStatus: existing.status };
      }
      this.db.db
        .update(pushOutbox)
        .set({
          status: 'pending',
          attemptCount: 0,
          nextAttemptAt: nowMs,
          lastError: null,
          lastStatusCode: null,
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

  redriveBatch(filter?: RedriveFilter): RedriveBatchResult {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const limit = Math.max(1, Math.min(filter?.limit ?? 100, 500));
    const result = this.db.client.transaction((): RedriveBatchResult => {
      const conditions = [eq(pushOutbox.status, filter?.status ?? 'failed')];
      if (filter?.ids && filter.ids.length > 0) {
        conditions.push(inArray(pushOutbox.id, [...filter.ids]));
      }
      const rows = this.db.db
        .select({ id: pushOutbox.id })
        .from(pushOutbox)
        .where(and(...conditions))
        .orderBy(asc(pushOutbox.createdAt))
        .limit(limit)
        .all();
      if (rows.length === 0) return { redrivenCount: 0, ids: [] };
      const ids = rows.map((row) => row.id);
      this.db.db
        .update(pushOutbox)
        .set({
          status: 'pending',
          attemptCount: 0,
          nextAttemptAt: nowMs,
          lastError: null,
          lastStatusCode: null,
          updatedAt: nowIso,
        })
        .where(inArray(pushOutbox.id, ids))
        .run();
      return { redrivenCount: ids.length, ids };
    })();
    if (result.redrivenCount > 0) this.kick();
    return result;
  }

  purge(filter?: PurgeFilter): PurgeResult {
    const status = filter?.status;
    const conditions = status
      ? [eq(pushOutbox.status, status)]
      : [inArray(pushOutbox.status, ['delivered', 'failed'])];
    if (filter?.ids && filter.ids.length > 0) {
      conditions.push(inArray(pushOutbox.id, [...filter.ids]));
    }
    const rows = this.db.db
      .delete(pushOutbox)
      .where(and(...conditions))
      .returning({ id: pushOutbox.id })
      .all();
    return { purgedCount: rows.length, ids: rows.map((row) => row.id) };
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
          },
          body: job.payloadJson,
          signal: controller.signal,
        },
      );

      if (response.ok) {
        await this.parseIngestResponse(response);
        this.markDelivered(job.id, response.status);
        return;
      }

      const bodyText = await response.text().catch(() => '');
      const detail = bodyText.trim().slice(0, 300);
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

  private async parseIngestResponse(response: Response): Promise<void> {
    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      return;
    }
    const parsed = eventIngestResponseSchema.safeParse(raw);
    if (!parsed.success) {
      this.logger.warn('outbox', 'Hub accepted event with an unexpected response shape', {
        status: response.status,
      });
    }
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
      ] ?? 5_000;
    this.db.db
      .update(pushOutbox)
      .set({
        status: 'pending',
        attemptCount,
        nextAttemptAt: nowMs + delay,
        lastError: message.slice(0, 500),
        lastStatusCode: statusCode,
        updatedAt: new Date(nowMs).toISOString(),
      })
      .where(eq(pushOutbox.id, job.id))
      .run();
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
        lastError: message.slice(0, 500),
        lastStatusCode: statusCode,
        updatedAt: new Date(nowMs).toISOString(),
      })
      .where(eq(pushOutbox.id, job.id))
      .run();
    this.logger.error('outbox', 'Hub permanently rejected event', {
      outboxId: job.id,
      statusCode,
      error: message,
    });
  }
}
