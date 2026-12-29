import path from 'node:path';
import {
  createServiceLogger,
  loadRuntimeSecrets,
  type LoadRuntimeSecretsOptions,
  type RuntimeSecrets,
  type ServiceLogger,
} from '@mg/shared';
import { openMailCollectorDatabase, type MailCollectorDbHandle } from './db';
import { createImapConnectionFactory } from './imap/client';
import { MailPoller, prunePollLogs } from './imap/poller';
import { MailPollScheduler, type MailMonitoring, type MailUnreachableInfo } from './imap/scheduler';
import type { MailConnectionFactory } from './imap/types';
import { PushOutboxWorker, type DeliverToHub } from './outbox/worker';

export interface CreateMailCollectorRuntimeOptions {
  /** Shared database handle owned by the caller; when omitted, opens `dbPath`. */
  db?: MailCollectorDbHandle;
  /** Path to `mail-collector.db` or `':memory:'`. Defaults to `<secrets.dataDir>/mail-collector.db`. */
  dbPath?: string;
  /** Pre-loaded runtime secrets (useful for deterministic testing). */
  secrets?: RuntimeSecrets;
  /** Options forwarded to `loadRuntimeSecrets` when `secrets` is omitted. */
  secretsOptions?: LoadRuntimeSecretsOptions;
  /** Custom IMAP connection factory (tests inject a deterministic fake). */
  imapFactory?: MailConnectionFactory;
  /** In-process hub ingestion seam; production wires this directly to the hub runtime. */
  deliverToHub?: DeliverToHub;
  /** Custom clock returning Unix epoch milliseconds. */
  now?: () => number;
  /** Custom structured logger. */
  logger?: ServiceLogger;
  /** Whether to start the scheduled poller and outbox worker. Defaults to `false`. */
  startWorkers?: boolean;
  /** Outbox worker polling interval in ms. */
  outboxPollIntervalMs?: number;
  /** Outbox worker batch size. */
  outboxBatchSize?: number;
  /** Outbox retry backoff schedule in ms. */
  outboxBackoffScheduleMs?: readonly number[];
  /** Automatic outbox delivery attempts before a row is parked as `failed`. */
  outboxMaxAttemptCount?: number;
  /** Account scheduler tick interval in ms. */
  pollTickIntervalMs?: number;
  /** IMAP TCP connect/greeting timeout in ms. */
  imapConnectionTimeoutMs?: number;
  /** IMAP socket inactivity timeout in ms. */
  imapSocketTimeoutMs?: number;
  /** Hard byte limit enforced per raw IMAP message before downloading its body. */
  imapMaxMessageBytes?: number;
  /** Emitted whenever mailbox monitoring state changes. */
  onMonitoringChange?: (monitoring: Record<string, MailMonitoring>) => void;
  /** Emitted when an account stays unreachable past the reconnect backoff ceiling or the failure alert threshold. */
  onAccountUnreachable?: (info: MailUnreachableInfo) => void;
  /** Emitted when a previously failing account completes a successful poll. */
  onAccountReachable?: (accountId: string) => void;
  /** Emitted whenever a poll log entry is persisted. */
  onPollLog?: (accountId: string) => void;
  /** Optional proxy connectivity check invoked before saving custom proxies. */
  checkCustomProxy?: (rawUrl: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Emitted whenever push outbox job statuses transition. */
  onOutboxChange?: (ids: string[]) => void;
}

export interface MailCollectorRuntime {
  readonly db: MailCollectorDbHandle;
  readonly secrets: RuntimeSecrets;
  readonly logger: ServiceLogger;
  readonly now: () => number;
  readonly imapFactory: MailConnectionFactory;
  readonly poller: MailPoller;
  readonly outbox: PushOutboxWorker;
  readonly scheduler: MailPollScheduler;
  readonly checkCustomProxy?: (
    rawUrl: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  startWorkers(): void;
  close(): Promise<void>;
}

export function createMailCollectorRuntime(
  options?: CreateMailCollectorRuntimeOptions,
): MailCollectorRuntime {
  const now = options?.now ?? (() => Date.now());
  const logger = options?.logger ?? createServiceLogger({ service: 'mail-collector', now });
  const secrets = options?.secrets ?? loadRuntimeSecrets(options?.secretsOptions);
  const dbPath = options?.dbPath ?? path.join(secrets.dataDir, 'mail-collector.db');
  const ownsDb = options?.db === undefined;
  const db = options?.db ?? openMailCollectorDatabase(dbPath);
  const deliverToHub: DeliverToHub =
    options?.deliverToHub ??
    (() =>
      Promise.resolve({
        ok: false,
        retryable: true,
        error: 'Hub is not wired in this mail collector runtime',
      }));
  const imapFactory =
    options?.imapFactory ??
    createImapConnectionFactory({
      ...(options?.imapConnectionTimeoutMs !== undefined
        ? { connectionTimeoutMs: options.imapConnectionTimeoutMs }
        : {}),
      ...(options?.imapSocketTimeoutMs !== undefined
        ? { socketTimeoutMs: options.imapSocketTimeoutMs }
        : {}),
      ...(options?.imapMaxMessageBytes !== undefined
        ? { maxMessageBytes: options.imapMaxMessageBytes }
        : {}),
    });

  const poller = new MailPoller({
    db,
    encryptKey: secrets.encryptKey,
    imapFactory,
    now,
    logger,
    ...(options?.onPollLog ? { onPollLog: options.onPollLog } : {}),
  });
  const outbox = new PushOutboxWorker({
    db,
    deliverToHub,
    now,
    logger,
    ...(options?.onOutboxChange ? { onOutboxChange: options.onOutboxChange } : {}),
    ...(options?.outboxPollIntervalMs !== undefined
      ? { pollIntervalMs: options.outboxPollIntervalMs }
      : {}),
    ...(options?.outboxBatchSize !== undefined ? { batchSize: options.outboxBatchSize } : {}),
    ...(options?.outboxBackoffScheduleMs !== undefined
      ? { backoffScheduleMs: options.outboxBackoffScheduleMs }
      : {}),
    ...(options?.outboxMaxAttemptCount !== undefined
      ? { maxAttemptCount: options.outboxMaxAttemptCount }
      : {}),
  });
  const scheduler = new MailPollScheduler({
    db,
    poller,
    now,
    logger,
    ...(options?.onMonitoringChange ? { onMonitoringChange: options.onMonitoringChange } : {}),
    ...(options?.onAccountUnreachable
      ? { onAccountUnreachable: options.onAccountUnreachable }
      : {}),
    ...(options?.onAccountReachable ? { onAccountReachable: options.onAccountReachable } : {}),
    ...(options?.pollTickIntervalMs !== undefined
      ? { tickIntervalMs: options.pollTickIntervalMs }
      : {}),
  });

  const startWorkers = (): void => {
    prunePollLogs(db);
    outbox.start();
    scheduler.start();
  };
  if (options?.startWorkers) {
    startWorkers();
  }

  let closed = false;
  return {
    db,
    secrets,
    logger,
    now,
    imapFactory,
    poller,
    outbox,
    scheduler,
    ...(options?.checkCustomProxy ? { checkCustomProxy: options.checkCustomProxy } : {}),
    startWorkers,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      logger.info('runtime', 'Shutting down mail-collector runtime');
      await scheduler.stop();
      await outbox.stop();
      if (ownsDb) db.close();
      logger.flush();
    },
  };
}
