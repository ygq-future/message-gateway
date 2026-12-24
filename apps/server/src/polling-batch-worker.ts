/**
 * Shared single-flight polling batch loop for SQLite-backed background queues.
 * Guarantees at most one active drain loop, coalesces concurrent `kick()` calls, recovers stale
 * `processing` rows on start, and requeues claimed rows interrupted by `stop()`.
 */
export interface PollingBatchWorkerOptions<TJob extends { id: string }> {
  pollIntervalMs: number;
  recoverStale: () => number;
  claimDueBatch: () => TJob[];
  executeJob: (job: TJob) => Promise<void>;
  requeueInterruptedJob: (jobId: string) => void;
  onBeforeStop?: () => void;
  onDrainError?: (err: unknown) => void;
}

export class PollingBatchWorker<TJob extends { id: string }> {
  private readonly pollIntervalMs: number;
  private readonly recoverStale: () => number;
  private readonly claimDueBatch: () => TJob[];
  private readonly executeJob: (job: TJob) => Promise<void>;
  private readonly requeueInterruptedJob: (jobId: string) => void;
  private readonly onBeforeStop: (() => void) | undefined;
  private readonly onDrainError: ((err: unknown) => void) | undefined;
  private timer: ReturnType<typeof setInterval> | null = null;
  private drainPromise: Promise<number> | null = null;
  private pendingKick = false;
  private stopped = false;

  constructor(options: PollingBatchWorkerOptions<TJob>) {
    this.pollIntervalMs = options.pollIntervalMs;
    this.recoverStale = options.recoverStale;
    this.claimDueBatch = options.claimDueBatch;
    this.executeJob = options.executeJob;
    this.requeueInterruptedJob = options.requeueInterruptedJob;
    this.onBeforeStop = options.onBeforeStop;
    this.onDrainError = options.onDrainError;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.recoverStale();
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
    this.drainPromise = this.drainLoop().finally(() => {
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
    this.onBeforeStop?.();
    if (this.drainPromise) {
      await this.drainPromise;
    }
  }

  async flush(): Promise<void> {
    while (this.drainPromise !== null) {
      await this.drainPromise;
    }
    if (this.stopped) return;
    const drain = this.drainLoop().finally(() => {
      if (this.drainPromise === drain) this.drainPromise = null;
      if (this.pendingKick && !this.stopped) {
        this.pendingKick = false;
        this.kick();
      }
    });
    this.drainPromise = drain;
    await drain;
    while (this.drainPromise !== null) {
      await this.drainPromise;
    }
  }

  async processOnce(): Promise<number> {
    let attempts = 0;
    while (!this.stopped) {
      const claimed = this.claimDueBatch();
      if (claimed.length === 0) break;
      for (let i = 0; i < claimed.length; i += 1) {
        const job = claimed[i];
        if (!job) continue;
        if (this.stopped) {
          this.requeueInterruptedJob(job.id);
          continue;
        }
        try {
          await this.executeJob(job);
          attempts += 1;
        } catch (err) {
          for (let j = i; j < claimed.length; j += 1) {
            const pending = claimed[j];
            if (pending) this.requeueInterruptedJob(pending.id);
          }
          throw err;
        }
      }
    }
    return attempts;
  }

  private async drainLoop(): Promise<number> {
    try {
      return await this.processOnce();
    } catch (err) {
      if (this.onDrainError) {
        this.onDrainError(err);
        return 0;
      }
      throw err;
    }
  }
}
