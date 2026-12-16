import path from 'node:path';
import {
  createServiceLogger,
  getPeer as getSharedPeer,
  loadRuntimeSecrets,
  type LoadRuntimeSecretsOptions,
  type RuntimeSecrets,
  type ServiceLogger,
} from '@mg/shared';
import { openMailCollectorDatabase, type MailCollectorDbHandle } from './db';
import { createImapConnectionFactory } from './imap/client';
import { MailPoller } from './imap/poller';
import { MailPollScheduler } from './imap/scheduler';
import type { MailConnectionFactory } from './imap/types';
import { PushOutboxWorker, type FetchLike, type HubDeliveryConfig } from './outbox/worker';
import { MAIL_SETTINGS_DEFAULTS } from '../defaults';
import { resolveHubBaseUrl, resolveHubInternalToken } from './settings';

export interface PeerConnection {
  url: string;
  token: string;
}
export type ResolvePeer = (serviceId: string) => PeerConnection | undefined;

export interface CreateMailCollectorRuntimeOptions {
  /** Path to `mail-collector.db` or `':memory:'`. Defaults to `<secrets.dataDir>/mail-collector.db`. */
  dbPath?: string;
  /** Pre-loaded runtime secrets (useful for deterministic testing). */
  secrets?: RuntimeSecrets;
  /** Options forwarded to `loadRuntimeSecrets` when `secrets` is omitted. */
  secretsOptions?: LoadRuntimeSecretsOptions;
  /** Custom IMAP connection factory (tests inject a deterministic fake). */
  imapFactory?: MailConnectionFactory;
  /** Default Hub admin/internal base URL when `hub.baseUrl` is unset. */
  hubBaseUrl?: string;
  /** Custom `fetch` implementation for Hub delivery and connectivity tests. */
  fetchImpl?: FetchLike;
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
  /** Outbox HTTP request timeout in ms. */
  outboxRequestTimeoutMs?: number;
  /** Automatic outbox delivery attempts before a row is parked as `failed`. */
  outboxMaxAttemptCount?: number;
  /** Account scheduler tick interval in ms. */
  pollTickIntervalMs?: number;
  /** IMAP TCP connect/greeting timeout in ms. */
  imapConnectionTimeoutMs?: number;
  /** IMAP socket inactivity timeout in ms. */
  imapSocketTimeoutMs?: number;
  /** Federation peer resolver; defaults to `@mg/shared` `getPeer` (tests inject a stub). */
  resolvePeer?: ResolvePeer;
}

export interface MailCollectorRuntime {
  readonly db: MailCollectorDbHandle;
  readonly secrets: RuntimeSecrets;
  readonly logger: ServiceLogger;
  readonly now: () => number;
  readonly fetchImpl: FetchLike;
  readonly imapFactory: MailConnectionFactory;
  readonly poller: MailPoller;
  readonly outbox: PushOutboxWorker;
  readonly scheduler: MailPollScheduler;
  readonly defaultHubBaseUrl: string;
  readonly resolvePeer: ResolvePeer;
  resolveHubConfig(): HubDeliveryConfig;
  close(): Promise<void>;
}

export function createMailCollectorRuntime(
  options?: CreateMailCollectorRuntimeOptions,
): MailCollectorRuntime {
  const now = options?.now ?? (() => Date.now());
  const logger = options?.logger ?? createServiceLogger({ service: 'mail-collector', now });
  const secrets = options?.secrets ?? loadRuntimeSecrets(options?.secretsOptions);
  const dbPath = options?.dbPath ?? path.join(secrets.dataDir, 'mail-collector.db');
  const db = openMailCollectorDatabase(dbPath);
  const fetchImpl = options?.fetchImpl ?? fetch;
  const defaultHubBaseUrl =
    options?.hubBaseUrl ?? Bun.env.WEBHOOK_HUB_INTERNAL_URL ?? MAIL_SETTINGS_DEFAULTS.hubBaseUrl;
  const resolvePeer: ResolvePeer =
    options?.resolvePeer ?? ((serviceId) => getSharedPeer(serviceId));
  const imapFactory =
    options?.imapFactory ??
    createImapConnectionFactory({
      ...(options?.imapConnectionTimeoutMs !== undefined
        ? { connectionTimeoutMs: options.imapConnectionTimeoutMs }
        : {}),
      ...(options?.imapSocketTimeoutMs !== undefined
        ? { socketTimeoutMs: options.imapSocketTimeoutMs }
        : {}),
    });

  const resolveHubConfig = (): HubDeliveryConfig => {
    const peer = resolvePeer('webhook-hub');
    if (peer) return { baseUrl: peer.url.replace(/\/+$/, ''), token: peer.token };
    return {
      baseUrl: resolveHubBaseUrl(db, defaultHubBaseUrl),
      token: resolveHubInternalToken(db, secrets.encryptKey, secrets.internalApiToken),
    };
  };

  const poller = new MailPoller({
    db,
    encryptKey: secrets.encryptKey,
    imapFactory,
    now,
    logger,
  });
  const outbox = new PushOutboxWorker({
    db,
    resolveHubConfig,
    fetchImpl,
    now,
    logger,
    ...(options?.outboxPollIntervalMs !== undefined
      ? { pollIntervalMs: options.outboxPollIntervalMs }
      : {}),
    ...(options?.outboxBatchSize !== undefined ? { batchSize: options.outboxBatchSize } : {}),
    ...(options?.outboxBackoffScheduleMs !== undefined
      ? { backoffScheduleMs: options.outboxBackoffScheduleMs }
      : {}),
    ...(options?.outboxRequestTimeoutMs !== undefined
      ? { requestTimeoutMs: options.outboxRequestTimeoutMs }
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
    ...(options?.pollTickIntervalMs !== undefined
      ? { tickIntervalMs: options.pollTickIntervalMs }
      : {}),
  });

  if (options?.startWorkers) {
    outbox.start();
    scheduler.start();
  }

  let closed = false;
  return {
    db,
    secrets,
    logger,
    now,
    fetchImpl,
    imapFactory,
    poller,
    outbox,
    scheduler,
    defaultHubBaseUrl,
    resolvePeer,
    resolveHubConfig,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      logger.info('runtime', 'Shutting down mail-collector runtime');
      await scheduler.stop();
      await outbox.stop();
      db.close();
      logger.flush();
    },
  };
}
