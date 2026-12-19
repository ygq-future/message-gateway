import type { MailEventStatusCallback, MailHubFinalStatus, MailHubRouteSummary } from '@mg/shared';
import {
  MAIL_ROUTE_REASON_MAX_CHARS,
  DEFAULT_MAIL_CALLBACK_BATCH_SIZE,
  DEFAULT_MAIL_QUEUE_BATCH_SIZE,
  DEFAULT_MAIL_QUEUE_POLL_INTERVAL_MS,
} from '../../defaults';
import { isAuditFilterStatus, type AuditStatus } from '../audit/types';
import type { WebhookHubDbHandle } from '../db';
import type { MailJobRow } from '../db/mail-jobs-schema';
import { describeError } from '../errors';
import type { MailCallbackPort } from './callback';
import {
  abandonCallback,
  claimDueMailJobs,
  completeMailJob,
  listPendingCallbacks,
  markCallbackDelivered,
  readMailJobRoutes,
  recoverStaleMailJobs,
  rescheduleCallback,
  retryMailJob,
  type MailJobCompletion,
} from './store';

/** Terminal pipeline result the queue needs to build the Mail callback. */
export interface MailJobOutcome {
  auditId: string | null;
  status: AuditStatus;
  suppressionReason?: string;
  routes: MailHubRouteSummary[];
}

export interface MailQueueWorkerDeps {
  db: WebhookHubDbHandle;
  now: () => number;
  logger: {
    debug(category: string, message: string, fields?: Record<string, unknown>): void;
    info(category: string, message: string, fields?: Record<string, unknown>): void;
    warn(category: string, message: string, fields?: Record<string, unknown>): void;
    error(category: string, message: string, fields?: Record<string, unknown>): void;
  };
  processJob(job: MailJobRow): Promise<MailJobOutcome>;
  callbacks: MailCallbackPort;
}

export interface MailQueueWorkerOptions extends MailQueueWorkerDeps {
  pollIntervalMs?: number;
  batchSize?: number;
  callbackBatchSize?: number;
  /** Disables the background timer; tests drive `drain()`/`flush()` directly. */
  autoStart?: boolean;
}

/**
 * Maps the audit outcome onto the wire status Mail stores.
 *
 * `dispatched` means every matched route was accepted by the Chat Gateway delivery queue; mixed
 * outcomes become `partial` so an operator never sees a half-failed event reported as success.
 */
export function resolveHubStatus(
  auditStatus: AuditStatus,
  routes: readonly MailHubRouteSummary[],
  suppressionReason = 'ai_should_notify_false',
): { status: MailHubFinalStatus; reason: string | null } {
  if (auditStatus === 'suppressed') return { status: 'suppressed', reason: suppressionReason };
  if (isAuditFilterStatus(auditStatus)) return { status: 'suppressed', reason: auditStatus };
  if (auditStatus === 'deduplicated')
    return { status: 'deduplicated', reason: 'duplicate_mail_body' };
  if (auditStatus === 'unrouted') return { status: 'unrouted', reason: 'no_routing_rule_matched' };
  if (auditStatus === 'dropped') {
    const reason =
      routes.find((route) => route.status === 'dropped' && route.reason)?.reason ??
      'dropped_by_rule';
    return { status: 'suppressed', reason };
  }

  const failed = routes.filter((route) => route.status === 'failed');
  const accepted = routes.filter(
    (route) => route.status === 'dispatched' || route.status === 'deduplicated',
  );
  if (failed.length > 0 && accepted.length > 0) {
    return {
      status: 'partial',
      reason: `${accepted.length} of ${routes.length} routes queued; ${failed.length} failed`,
    };
  }
  if (failed.length > 0) {
    return { status: 'failed', reason: failed[0]?.reason ?? 'all_routes_failed' };
  }
  if (auditStatus === 'dispatch_failed') return { status: 'failed', reason: 'dispatch_failed' };
  if (accepted.length === 0) {
    return { status: 'unrouted', reason: 'no_deliverable_route' };
  }
  return { status: 'dispatched', reason: null };
}

function buildCallback(job: MailJobRow, nowIso: string): MailEventStatusCallback {
  return {
    schemaVersion: 1,
    eventId: job.eventId,
    idempotencyKey: job.idempotencyKey,
    attempt: job.attempt,
    status: (job.hubStatus ?? 'failed') as MailEventStatusCallback['status'],
    ...(job.hubStatusReason
      ? { reason: job.hubStatusReason.slice(0, MAIL_ROUTE_REASON_MAX_CHARS) }
      : {}),
    ...(job.auditId ? { auditId: job.auditId } : {}),
    routes: readMailJobRoutes(job),
    processedAt: job.finishedAt ? new Date(job.finishedAt).toISOString() : nowIso,
  };
}

/**
 * Durable internal-mail worker.
 *
 * One timer drives two independent loops: processing claimed jobs (bounded retries, then a
 * terminal `failed` callback) and delivering queued callbacks to Mail (long retries, then
 * `abandoned`). Both loops are restart-safe: a crash mid-job leaves `processing` rows that
 * `recoverStaleMailJobs` requeues on boot, and a crash mid-callback leaves `pending` rows that the
 * next tick retries.
 */
export class MailQueueWorker {
  private readonly deps: MailQueueWorkerDeps;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly callbackBatchSize: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private callbacksRunning: Promise<number> | null = null;
  private readonly running = new Set<Promise<void>>();
  private stopped = false;
  private started = false;

  constructor(options: MailQueueWorkerOptions) {
    this.deps = options;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_MAIL_QUEUE_POLL_INTERVAL_MS;
    this.batchSize = options.batchSize ?? DEFAULT_MAIL_QUEUE_BATCH_SIZE;
    this.callbackBatchSize = options.callbackBatchSize ?? DEFAULT_MAIL_CALLBACK_BATCH_SIZE;
    if (options.autoStart !== false) this.start();
  }

  /** Requeues jobs interrupted by the previous process before the first tick. */
  recover(): number {
    return recoverStaleMailJobs(this.deps.db, this.deps.now());
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.started = true;
    this.recover();
    // No immediate kick: recovered jobs are picked up by the first tick, and an idle start must not
    // open database work that a synchronous shutdown would race with.
    this.timer = setInterval(() => this.kick(), this.pollIntervalMs);
  }

  /** True while a processing or callback pass is in flight; shutdown must wait for these. */
  hasActiveWork(): boolean {
    return this.running.size > 0 || this.callbacksRunning !== null;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.started = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await Promise.all([...this.running, this.callbacksRunning]);
  }

  kick(): void {
    if (this.stopped || !this.started) return;
    // A slow provider must not hold up receipts for completed messages.
    if (!this.callbacksRunning) {
      void this.sendCallbacks().catch((error: unknown) => {
        this.deps.logger.error('mail-queue', 'Callback delivery pass failed', { error });
      });
    }
    try {
      this.startDueJobs();
    } catch (error) {
      this.deps.logger.error('mail-queue', 'Mail job claim failed', { error });
    }
  }

  private startDueJobs(): void {
    const limit = this.batchSize - this.running.size;
    if (this.stopped || limit <= 0) return;
    const jobs = claimDueMailJobs(this.deps.db, { nowMs: this.deps.now(), limit });
    for (const job of jobs) {
      const work = this.processOne(job).finally(() => {
        this.running.delete(work);
        if (this.started) this.kick();
      });
      this.running.add(work);
      void work.catch((error: unknown) => {
        this.deps.logger.error('mail-queue', 'Mail job persistence failed', {
          jobId: job.id,
          error,
        });
      });
    }
  }

  private sendCallbacks(): Promise<number> {
    this.callbacksRunning ??= this.deliverDueCallbacks().finally(() => {
      this.callbacksRunning = null;
    });
    return this.callbacksRunning;
  }

  async flush(): Promise<void> {
    this.startDueJobs();
    while (this.running.size > 0) {
      await Promise.all(this.running);
      this.startDueJobs();
    }
    if (this.callbacksRunning) await this.callbacksRunning;
    if (!this.stopped) await this.sendCallbacks();
  }

  private async processOne(job: MailJobRow): Promise<void> {
    try {
      const result = await this.deps.processJob(job);
      const resolved = resolveHubStatus(result.status, result.routes, result.suppressionReason);
      const completion: MailJobCompletion = {
        hubStatus: resolved.status,
        hubStatusReason: resolved.reason,
        routes: result.routes,
        auditId: result.auditId,
      };
      completeMailJob(this.deps.db, job.id, completion, this.deps.now());
      this.deps.logger.debug('mail-queue', 'Internal mail job processed', {
        jobId: job.id,
        eventId: job.eventId,
        attempt: job.attempt,
        hubStatus: resolved.status,
        routes: result.routes.length,
      });
    } catch (err) {
      const message = describeError(err);
      const { exhausted } = retryMailJob(this.deps.db, job, message, this.deps.now());
      this.deps.logger[exhausted ? 'error' : 'warn'](
        'mail-queue',
        exhausted
          ? 'Internal mail job failed permanently'
          : 'Internal mail job failed; retry scheduled',
        {
          jobId: job.id,
          eventId: job.eventId,
          attempt: job.attempt,
          attemptCount: job.attemptCount,
          error: message,
        },
      );
    }
  }

  private async deliverDueCallbacks(): Promise<number> {
    const jobs = listPendingCallbacks(this.deps.db, {
      nowMs: this.deps.now(),
      limit: this.callbackBatchSize,
    });
    let delivered = 0;
    for (const job of jobs) {
      if (this.stopped) break;
      const outcome = await this.deps.callbacks.applyStatus(
        buildCallback(job, new Date(this.deps.now()).toISOString()),
      );
      const nowMs = this.deps.now();
      if (outcome.ok) {
        markCallbackDelivered(this.deps.db, job.id, nowMs);
        delivered += 1;
        continue;
      }
      if (outcome.retryable) {
        rescheduleCallback(this.deps.db, job, outcome.error, nowMs);
        this.deps.logger.warn('mail-queue', 'Mail status callback failed; retry scheduled', {
          jobId: job.id,
          eventId: job.eventId,
          attempt: job.attempt,
          error: outcome.error,
        });
        continue;
      }
      // A 4xx from Mail cannot be fixed by retrying: the row is closed so operators can see it.
      abandonCallback(this.deps.db, job.id, outcome.error, nowMs);
      this.deps.logger.error('mail-queue', 'Mail status callback abandoned', {
        jobId: job.id,
        eventId: job.eventId,
        attempt: job.attempt,
        error: outcome.error,
      });
    }
    return delivered;
  }
}
