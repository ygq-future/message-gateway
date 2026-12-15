import type { CanonicalEvent, MailHubFinalStatus } from '@mg/shared';
import type { WebhookHubDbHandle } from '../db';
import type { MailJobRow } from '../db/mail-jobs-schema';
import type { EventProcessingResult } from '../processing/pipeline';
import type { MailCallbackClient } from './callback';
import { createMailJobProcessor, type MailJobEventContext } from './processor';
import {
  countMailJobs,
  enqueueMailJob,
  enqueueTerminalMailJob,
  findMailJobByEvent,
  rearmCallback,
  type EnqueueMailJobInput,
} from './store';
import { MailQueueWorker } from './worker';

/** Counters shown on the Hub overview so operators can see queue depth and stuck callbacks. */
export interface MailQueueStats {
  queued: number;
  processing: number;
  failed: number;
  callbacksPending: number;
}

/** Caller-supplied fields; the controller adds the master key so callers never handle it. */
export type MailQueueEnqueueInput = Omit<EnqueueMailJobInput, 'encryptKey'>;

/** A job that is already terminal on arrival; only the callback remains. */
export interface MailQueueTerminalInput {
  event: CanonicalEvent;
  attempt: number;
  receivedAt: string;
  status: MailHubFinalStatus;
  reason: string | null;
  nowMs: number;
}

export interface MailQueueController {
  /** Persists the accepted event and wakes the worker; resolves once the row is committed. */
  enqueue(input: MailQueueEnqueueInput): { job: MailJobRow; created: boolean };
  /** Persists a terminal outcome (duplicate body) whose callback must still reach Mail. */
  enqueueTerminal(input: MailQueueTerminalInput): { job: MailJobRow; created: boolean };
  /** Returns the stored job for an event generation, used by deduplicated re-ACKs. */
  findJob(eventId: string, attempt: number): MailJobRow | undefined;
  /** Re-arms a delivered callback after a duplicate ingest asks for the status again. */
  rearmCallback(jobId: string): void;
  /** Nudges the worker without waiting for the next tick. */
  kick(): void;
  /** Runs processing and callback delivery to completion; used by tests and shutdown drains. */
  flush(): Promise<void>;
  /** Requeues jobs left `processing` by a previous process; called once on worker start. */
  recover(): number;
  /** True while a job or callback pass is running; graceful shutdown awaits `stop()` first. */
  isBusy(): boolean;
  stats(): MailQueueStats;
  stop(): Promise<void>;
}

export interface CreateMailQueueOptions {
  db: WebhookHubDbHandle;
  /** Master key for encrypted job payloads and headers. */
  encryptKey: string;
  now: () => number;
  logger: {
    debug(category: string, message: string, fields?: Record<string, unknown>): void;
    info(category: string, message: string, fields?: Record<string, unknown>): void;
    warn(category: string, message: string, fields?: Record<string, unknown>): void;
    error(category: string, message: string, fields?: Record<string, unknown>): void;
  };
  processEvent(event: CanonicalEvent, context: MailJobEventContext): Promise<EventProcessingResult>;
  callbacks: MailCallbackClient;
  /** `false` keeps the queue idle; tests and route-only runtimes drive it manually. */
  autoStart?: boolean;
  pollIntervalMs?: number;
  batchSize?: number;
  callbackBatchSize?: number;
}

/**
 * Wires the durable mail queue: store, processor and worker.
 *
 * Kept as a thin controller so the runtime can expose `enqueue`/`stats` while the worker owns all
 * timing, retry and restart-recovery behaviour.
 */
export function createMailQueue(options: CreateMailQueueOptions): MailQueueController {
  const processJob = createMailJobProcessor({
    db: options.db,
    encryptKey: options.encryptKey,
    processEvent: (event, context) => options.processEvent(event, context),
  });
  const worker = new MailQueueWorker({
    db: options.db,
    now: options.now,
    logger: options.logger,
    processJob,
    callbacks: options.callbacks,
    ...(options.autoStart !== undefined ? { autoStart: options.autoStart } : {}),
    ...(options.pollIntervalMs !== undefined ? { pollIntervalMs: options.pollIntervalMs } : {}),
    ...(options.batchSize !== undefined ? { batchSize: options.batchSize } : {}),
    ...(options.callbackBatchSize !== undefined
      ? { callbackBatchSize: options.callbackBatchSize }
      : {}),
  });

  return {
    enqueue: (input) => enqueueMailJob(options.db, { ...input, encryptKey: options.encryptKey }),
    enqueueTerminal: (input) => enqueueTerminalMailJob(options.db, input),
    findJob: (eventId, attempt) => findMailJobByEvent(options.db, eventId, attempt),
    rearmCallback: (jobId) => rearmCallback(options.db, jobId, options.now()),
    kick: () => worker.kick(),
    flush: () => worker.flush(),
    recover: () => worker.recover(),
    isBusy: () => worker.hasActiveWork(),
    stats: () => countMailJobs(options.db),
    stop: () => worker.stop(),
  };
}
