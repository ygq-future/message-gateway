import { createSilentLogger, type ServiceLogger } from '@mg/shared';
import { DEFAULT_PUSH } from '@mg/shared/defaults';
import { and, asc, eq, inArray, lte } from 'drizzle-orm';
import { DELIVERY_DEFAULTS, PAGINATION_DEFAULTS } from '../defaults';
import {
  deliveryJobs,
  providerAccounts,
  readGatewaySettings,
  type ChatGatewayDbHandle,
  type DeliveryJobRow,
} from '../db';
import {
  PushDeliveryError,
  isAbortOrTimeoutError,
  providerTargetTypeSchema,
  resolveProviderProxyUrl,
  type PushDeliveryResult,
  type PushMessagePayload,
  type PushProviderRegistry,
} from '../providers';

export type DeliveryJobStatus = 'pending' | 'processing' | 'delivered' | 'retrying' | 'dead_letter';

export interface DeliveryWorkerOptions {
  db: ChatGatewayDbHandle;
  providers: PushProviderRegistry;
  encryptKey: string;
  now?: () => number;
  pollIntervalMs?: number;
  batchSize?: number;
  maxAttempts?: number;
  backoffScheduleMs?: readonly number[];
  onWorkerError?: (err: unknown) => void;
  logger?: ServiceLogger;
  onDeliveryChange?: (ids: string[]) => void;
  onDeadLetter?: (info: {
    jobId: string;
    channelAlias: string;
    providerType: string;
    errorCode: string;
    error: string;
  }) => void;
}

export interface RedriveFilter {
  ids?: readonly string[];
  status?: 'dead_letter' | 'retrying';
  providerAccountId?: string;
  channelAlias?: string;
  limit?: number;
}

export interface RedriveBatchResult {
  redrivenCount: number;
  ids: string[];
}

export interface SingleRedriveResult {
  ok: true;
  job: DeliveryJobRow;
}

export type SingleRedriveOutcome =
  | SingleRedriveResult
  | { ok: false; reason: 'not_found' | 'invalid_status'; currentStatus?: string };

function parseMetadataJson(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fallback to empty object if metadata was somehow corrupted.
  }
  return {};
}

export class DeliveryWorker {
  readonly maxAttempts: number;

  private readonly db: ChatGatewayDbHandle;
  private readonly providers: PushProviderRegistry;
  private readonly encryptKey: string;
  private readonly now: () => number;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly backoffScheduleMs: readonly number[];
  private readonly onWorkerError: (err: unknown) => void;
  private readonly logger: ServiceLogger;
  private readonly onDeliveryChange: ((ids: string[]) => void) | undefined;
  private readonly onDeadLetter: DeliveryWorkerOptions['onDeadLetter'];
  private timer: ReturnType<typeof setInterval> | null = null;
  private drainPromise: Promise<number> | null = null;
  private pendingKick = false;
  private stopped = false;
  private readonly activeControllers = new Set<AbortController>();

  constructor(options: DeliveryWorkerOptions) {
    this.db = options.db;
    this.providers = options.providers;
    this.encryptKey = options.encryptKey;
    this.now = options.now ?? (() => Date.now());
    this.pollIntervalMs = options.pollIntervalMs ?? DELIVERY_DEFAULTS.pollIntervalMs;
    this.batchSize = options.batchSize ?? DELIVERY_DEFAULTS.batchSize;
    this.maxAttempts = options.maxAttempts ?? DELIVERY_DEFAULTS.maxAttempts;
    this.backoffScheduleMs = options.backoffScheduleMs ?? DELIVERY_DEFAULTS.backoffScheduleMs;
    this.logger = options.logger ?? createSilentLogger('chat-gateway');
    this.onDeliveryChange = options.onDeliveryChange;
    this.onDeadLetter = options.onDeadLetter;
    this.onWorkerError =
      options.onWorkerError ??
      ((err) => {
        this.logger.error('worker', 'Delivery worker drain failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
  }

  /**
   * Requeues jobs left in `processing` state after an unclean process exit.
   */
  recoverStaleProcessingJobs(): number {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleRows = this.db.db
      .select({ id: deliveryJobs.id })
      .from(deliveryJobs)
      .where(eq(deliveryJobs.status, 'processing'))
      .all();

    if (staleRows.length === 0) return 0;

    this.db.db
      .update(deliveryJobs)
      .set({
        status: 'pending',
        nextAttemptAt: nowMs,
        updatedAt: nowIso,
      })
      .where(eq(deliveryJobs.status, 'processing'))
      .run();

    this.onDeliveryChange?.(staleRows.map((row) => row.id));
    return staleRows.length;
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
    this.drainPromise = this.drainDueJobsLoop().finally(() => {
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
  /**
   * Waits for any in-flight background drain to settle and processes remaining due jobs.
   */
  async flush(): Promise<void> {
    while (this.drainPromise) {
      await this.drainPromise;
    }
    if (!this.stopped) {
      await this.processOnce();
    }
  }

  /**
   * Synchronously claims and processes all currently due jobs (`next_attempt_at <= now()`).
   * Returns the total number of job attempts executed during this pass.
   */
  async processOnce(): Promise<number> {
    let totalProcessed = 0;
    while (!this.stopped) {
      const claimed = this.claimDueBatch();
      if (claimed.length === 0) break;
      for (const job of claimed) {
        if (this.stopped) {
          this.requeueInterruptedJob(job.id);
          continue;
        }
        await this.executeJob(job);
        totalProcessed += 1;
      }
    }
    return totalProcessed;
  }

  redriveJob(jobId: string): SingleRedriveOutcome {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();

    const outcome = this.db.client.transaction((): SingleRedriveOutcome => {
      const existing = this.db.db
        .select()
        .from(deliveryJobs)
        .where(eq(deliveryJobs.id, jobId))
        .get();

      if (!existing) {
        return { ok: false, reason: 'not_found' };
      }

      if (existing.status !== 'dead_letter' && existing.status !== 'retrying') {
        return {
          ok: false,
          reason: 'invalid_status',
          currentStatus: existing.status,
        };
      }

      this.db.db
        .update(deliveryJobs)
        .set({
          status: 'pending',
          attemptCount: 0,
          nextAttemptAt: nowMs,
          lastError: null,
          lastErrorCode: null,
          updatedAt: nowIso,
        })
        .where(eq(deliveryJobs.id, jobId))
        .run();

      const updated = this.db.db
        .select()
        .from(deliveryJobs)
        .where(eq(deliveryJobs.id, jobId))
        .get();

      return {
        ok: true,
        job: updated ?? {
          ...existing,
          status: 'pending',
          attemptCount: 0,
          nextAttemptAt: nowMs,
          lastError: null,
          lastErrorCode: null,
          updatedAt: nowIso,
        },
      };
    })();

    if (outcome.ok) {
      this.onDeliveryChange?.([jobId]);
      this.kick();
    }
    return outcome;
  }

  redriveBatch(filter?: RedriveFilter): RedriveBatchResult {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const limit = Math.max(
      1,
      Math.min(
        filter?.limit ?? PAGINATION_DEFAULTS.redriveDefaultLimit,
        PAGINATION_DEFAULTS.redriveMaxLimit,
      ),
    );

    const result = this.db.client.transaction((): RedriveBatchResult => {
      const targetStatuses: readonly string[] = filter?.status
        ? [filter.status]
        : ['dead_letter', 'retrying'];

      const conditions = [inArray(deliveryJobs.status, [...targetStatuses])];
      if (filter?.ids && filter.ids.length > 0) {
        conditions.push(inArray(deliveryJobs.id, [...filter.ids]));
      }
      if (filter?.providerAccountId) {
        conditions.push(eq(deliveryJobs.providerAccountId, filter.providerAccountId));
      }
      if (filter?.channelAlias) {
        conditions.push(eq(deliveryJobs.channelAlias, filter.channelAlias));
      }

      const candidates = this.db.db
        .select({ id: deliveryJobs.id })
        .from(deliveryJobs)
        .where(and(...conditions))
        .orderBy(asc(deliveryJobs.createdAt))
        .limit(limit)
        .all();

      if (candidates.length === 0) {
        return { redrivenCount: 0, ids: [] };
      }

      const ids = candidates.map((row) => row.id);
      this.db.db
        .update(deliveryJobs)
        .set({
          status: 'pending',
          attemptCount: 0,
          nextAttemptAt: nowMs,
          lastError: null,
          lastErrorCode: null,
          updatedAt: nowIso,
        })
        .where(inArray(deliveryJobs.id, ids))
        .run();

      return { redrivenCount: ids.length, ids };
    })();

    if (result.redrivenCount > 0) {
      this.onDeliveryChange?.(result.ids);
      this.kick();
    }
    return result;
  }

  private async drainDueJobsLoop(): Promise<number> {
    try {
      return await this.processOnce();
    } catch (err) {
      this.onWorkerError(err);
      return 0;
    }
  }

  private claimDueBatch(): DeliveryJobRow[] {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();

    const claimed = this.db.client.transaction((): DeliveryJobRow[] => {
      const dueRows = this.db.db
        .select()
        .from(deliveryJobs)
        .where(
          and(
            inArray(deliveryJobs.status, ['pending', 'retrying']),
            lte(deliveryJobs.nextAttemptAt, nowMs),
          ),
        )
        .orderBy(asc(deliveryJobs.nextAttemptAt), asc(deliveryJobs.createdAt))
        .limit(this.batchSize)
        .all();

      if (dueRows.length === 0) return [];

      const ids = dueRows.map((row) => row.id);
      this.db.db
        .update(deliveryJobs)
        .set({
          status: 'processing',
          updatedAt: nowIso,
        })
        .where(inArray(deliveryJobs.id, ids))
        .run();

      return dueRows.map((row) => ({
        ...row,
        status: 'processing',
        updatedAt: nowIso,
      }));
    })();

    if (claimed.length > 0) {
      this.onDeliveryChange?.(claimed.map((row) => row.id));
    }
    return claimed;
  }

  private requeueInterruptedJob(jobId: string): void {
    const nowMs = this.now();
    this.db.db
      .update(deliveryJobs)
      .set({
        status: 'pending',
        nextAttemptAt: nowMs,
        updatedAt: new Date(nowMs).toISOString(),
      })
      .where(and(eq(deliveryJobs.id, jobId), eq(deliveryJobs.status, 'processing')))
      .run();
    this.onDeliveryChange?.([jobId]);
  }

  private async executeJob(job: DeliveryJobRow): Promise<void> {
    const settings = readGatewaySettings(this.db, this.encryptKey);
    const controller = new AbortController();
    this.activeControllers.add(controller);
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, settings.httpTimeoutMs);

    try {
      const accountRow = this.db.db
        .select()
        .from(providerAccounts)
        .where(eq(providerAccounts.id, job.providerAccountId))
        .get();

      if (!accountRow) {
        throw new PushDeliveryError(
          `Provider account "${job.providerAccountId}" was deleted or not found`,
          {
            code: 'ACCOUNT_NOT_FOUND',
            retryable: false,
          },
        );
      }

      if (!accountRow.enabled) {
        throw new PushDeliveryError(
          `Provider account "${accountRow.name}" (${accountRow.id}) is disabled`,
          {
            code: 'ACCOUNT_DISABLED',
            retryable: false,
          },
        );
      }

      const account = this.providers.decodeAccountRow(accountRow, this.encryptKey);
      const targetType = providerTargetTypeSchema.parse(job.targetType);
      const proxyUrl = resolveProviderProxyUrl(
        account.proxyMode,
        account.proxyUrl,
        settings.defaultProxyUrl,
      );

      const message: PushMessagePayload = {
        dispatchId: job.dispatchId,
        deliveryJobId: job.id,
        title: job.title ?? undefined,
        content: job.content,
        format: job.format === 'text' ? 'text' : DEFAULT_PUSH.format,
        urgency:
          job.urgency === 'low' ||
          job.urgency === DEFAULT_PUSH.urgency ||
          job.urgency === 'high' ||
          job.urgency === 'critical'
            ? job.urgency
            : DEFAULT_PUSH.urgency,
        metadata: parseMetadataJson(job.metadataJson),
      };

      const result = await this.providers.send({
        account,
        targetType,
        targetId: job.targetId,
        message,
        proxyUrl,
        settings,
        signal: controller.signal,
      });

      this.markDelivered(job, result);
    } catch (err) {
      if (this.stopped && isAbortOrTimeoutError(err)) {
        this.requeueInterruptedJob(job.id);
        return;
      }
      this.markFailed(job, err);
    } finally {
      clearTimeout(timeoutId);
      this.activeControllers.delete(controller);
    }
  }

  private markDelivered(job: DeliveryJobRow, result: PushDeliveryResult): void {
    const nowIso = new Date(this.now()).toISOString();
    this.db.db
      .update(deliveryJobs)
      .set({
        status: 'delivered',
        attemptCount: job.attemptCount + 1,
        providerMessageId: result.providerMessageId ?? null,
        usedFallbackFormat: result.usedFallbackFormat,
        chunkCount: result.chunkCount,
        quotaWarning: result.quota?.warningTriggered ?? false,
        lastError: null,
        lastErrorCode: null,
        deliveredAt: nowIso,
        updatedAt: nowIso,
      })
      .where(eq(deliveryJobs.id, job.id))
      .run();
    this.onDeliveryChange?.([job.id]);
    this.logger.info('worker', 'Delivery succeeded', {
      jobId: job.id,
      channel: job.channelAlias,
      provider: job.providerType,
      targetType: job.targetType,
      attempt: job.attemptCount + 1,
      chunks: result.chunkCount,
      fallback: result.usedFallbackFormat || undefined,
    });
  }

  private markFailed(job: DeliveryJobRow, err: unknown): void {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const nextAttemptCount = job.attemptCount + 1;

    const deliveryError =
      err instanceof PushDeliveryError
        ? err
        : new PushDeliveryError(err instanceof Error ? err.message : String(err), {
            code: 'DELIVERY_ERROR',
            retryable: true,
          });

    const exhausted = nextAttemptCount >= job.maxAttempts;
    if (!deliveryError.retryable || exhausted) {
      this.db.db
        .update(deliveryJobs)
        .set({
          status: 'dead_letter',
          attemptCount: nextAttemptCount,
          lastError: deliveryError.message.slice(0, DELIVERY_DEFAULTS.lastErrorMaxChars),
          lastErrorCode: deliveryError.code,
          updatedAt: nowIso,
        })
        .where(eq(deliveryJobs.id, job.id))
        .run();
      this.onDeliveryChange?.([job.id]);
      this.logger.error('worker', 'Delivery moved to dead_letter', {
        jobId: job.id,
        channel: job.channelAlias,
        provider: job.providerType,
        attempt: nextAttemptCount,
        code: deliveryError.code,
        error: deliveryError.message,
      });
      this.onDeadLetter?.({
        jobId: job.id,
        channelAlias: job.channelAlias,
        providerType: job.providerType,
        errorCode: deliveryError.code,
        error: deliveryError.message.slice(0, DELIVERY_DEFAULTS.lastErrorMaxChars),
      });
      return;
    }

    const scheduleIndex = Math.min(nextAttemptCount - 1, this.backoffScheduleMs.length - 1);
    const defaultSchedule = DELIVERY_DEFAULTS.backoffScheduleMs;
    const baseDelayMs =
      this.backoffScheduleMs[scheduleIndex] ?? defaultSchedule[defaultSchedule.length - 1] ?? 0;
    const delayMs = Math.max(baseDelayMs, deliveryError.retryAfterMs ?? 0);

    this.db.db
      .update(deliveryJobs)
      .set({
        status: 'retrying',
        attemptCount: nextAttemptCount,
        nextAttemptAt: nowMs + delayMs,
        lastError: deliveryError.message.slice(0, DELIVERY_DEFAULTS.lastErrorMaxChars),
        lastErrorCode: deliveryError.code,
        updatedAt: nowIso,
      })
      .where(eq(deliveryJobs.id, job.id))
      .run();
    this.onDeliveryChange?.([job.id]);
    this.logger.warn('worker', 'Delivery failed, scheduled retry', {
      jobId: job.id,
      channel: job.channelAlias,
      provider: job.providerType,
      attempt: nextAttemptCount,
      retryInMs: delayMs,
      code: deliveryError.code,
      error: deliveryError.message,
    });
  }
}
