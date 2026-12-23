import path from 'node:path';
import {
  createServiceLogger,
  loadRuntimeSecrets,
  type LoadRuntimeSecretsOptions,
  type RuntimeSecrets,
  type ServiceLogger,
} from '@mg/shared';
import {
  BindingSessionManager,
  type BindingWebSocketFactory,
  type PublicBindingSession,
} from './binding';
import {
  incrementDailyQuotaCounter,
  openChatGatewayDatabase,
  type ChatGatewayDbHandle,
} from './db';
import {
  createDefaultProviderRegistry,
  type FetchLike,
  type PushProviderRegistry,
} from './providers';
import { DeliveryWorker } from './worker/delivery-worker';
export interface CreateChatGatewayRuntimeOptions {
  /** Shared database handle owned by the caller; when omitted, opens `dbPath`. */
  db?: ChatGatewayDbHandle;
  /** Path to `chat-gateway.db` or `':memory:'`. Defaults to `<secrets.dataDir>/chat-gateway.db`. */
  dbPath?: string;
  /** Pre-loaded runtime secrets (useful for deterministic testing). */
  secrets?: RuntimeSecrets;
  /** Options forwarded to `loadRuntimeSecrets` when `secrets` is omitted. */
  secretsOptions?: LoadRuntimeSecretsOptions;
  /** Custom `fetch` implementation for provider HTTP requests (useful for mocked tests). */
  fetch?: FetchLike;
  /** Custom clock returning Unix epoch milliseconds. */
  now?: () => number;
  /** Custom provider registry overriding the default QQ + Telegram registry. */
  providers?: PushProviderRegistry;
  /** Delivery worker polling interval in ms. */
  workerPollIntervalMs?: number;
  /** Delivery worker max attempts before moving to `dead_letter`. */
  workerMaxAttempts?: number;
  /** Custom backoff schedule in ms. */
  workerBackoffScheduleMs?: readonly number[];
  /** Whether to immediately start the background polling timer. Defaults to `false`. */
  startWorker?: boolean;
  /** Whether `dispatchPush` automatically kicks the worker after accepting new jobs. Defaults to `true`. */
  autoKickWorker?: boolean;
  /** Custom WebSocket factory for temporary QQ Gateway binding sessions (useful for tests). */
  createWebSocket?: BindingWebSocketFactory;
  /** Custom binding session TTL in ms. Defaults to 120_000 (120s). */
  bindingDefaultTtlMs?: number;
  /** Custom 6-digit binding code generator (useful for deterministic tests). */
  bindingGenerateCode?: () => string;
  /** Custom Telegram `getUpdates` long-poll timeout in seconds. */
  telegramPollTimeoutSec?: number;
  /** Custom Telegram `getUpdates` inter-poll interval in ms. */
  telegramPollIntervalMs?: number;
  /** Custom QQ Gateway HTTP & WS handshake timeout in ms. Defaults to 15_000 (15s). */
  qqHandshakeTimeoutMs?: number;
  /** Custom structured runtime logger. Defaults to `createServiceLogger({ service: 'chat-gateway' })`. */
  logger?: ServiceLogger;
  /** Emitted whenever delivery job statuses transition (claim, redrive, delivered, retry, dead_letter). */
  onDeliveryChange?: (ids: string[]) => void;
  /** Emitted whenever a delivery job exhausts retries or hits a permanent error (`dead_letter`). */
  onDeadLetter?: (info: {
    jobId: string;
    channelAlias: string;
    providerType: string;
    errorCode: string;
    error: string;
  }) => void;
  /** Optional proxy connectivity check invoked before saving custom proxies. */
  checkCustomProxy?: (rawUrl: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Emitted whenever a temporary binding session transitions state. */
  onBindingSessionChange?: (session: PublicBindingSession) => void;
}

export interface ChatGatewayRuntime {
  readonly db: ChatGatewayDbHandle;
  readonly secrets: RuntimeSecrets;
  readonly providers: PushProviderRegistry;
  readonly bindingSessions: BindingSessionManager;
  readonly worker: DeliveryWorker;
  readonly logger: ServiceLogger;
  readonly now: () => number;
  readonly autoKickWorker: boolean;
  readonly checkCustomProxy?: (
    rawUrl: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  close(): Promise<void>;
}

export function createChatGatewayRuntime(
  options?: CreateChatGatewayRuntimeOptions,
): ChatGatewayRuntime {
  const now = options?.now ?? (() => Date.now());
  const logger = options?.logger ?? createServiceLogger({ service: 'chat-gateway', now });
  const secrets = options?.secrets ?? loadRuntimeSecrets(options?.secretsOptions);
  const dbPath = options?.dbPath ?? path.join(secrets.dataDir, 'chat-gateway.db');
  const ownsDb = options?.db === undefined;
  const db = options?.db ?? openChatGatewayDatabase(dbPath);

  const providers =
    options?.providers ??
    createDefaultProviderRegistry({
      fetch: options?.fetch,
      now,
      recordQuota: (input) => incrementDailyQuotaCounter(db, input),
    });

  const bindingSessions = new BindingSessionManager({
    providers,
    fetch: options?.fetch,
    createWebSocket: options?.createWebSocket,
    now,
    generateCode: options?.bindingGenerateCode,
    defaultTtlMs: options?.bindingDefaultTtlMs,
    qqHandshakeTimeoutMs: options?.qqHandshakeTimeoutMs,
    telegramPollTimeoutSec: options?.telegramPollTimeoutSec,
    telegramPollIntervalMs: options?.telegramPollIntervalMs,
    logger,
    ...(options?.onBindingSessionChange ? { onSessionChange: options.onBindingSessionChange } : {}),
  });

  const worker = new DeliveryWorker({
    db,
    providers,
    encryptKey: secrets.encryptKey,
    now,
    pollIntervalMs: options?.workerPollIntervalMs,
    maxAttempts: options?.workerMaxAttempts,
    backoffScheduleMs: options?.workerBackoffScheduleMs,
    logger,
    ...(options?.onDeliveryChange ? { onDeliveryChange: options.onDeliveryChange } : {}),
    ...(options?.onDeadLetter ? { onDeadLetter: options.onDeadLetter } : {}),
  });

  if (options?.startWorker) {
    worker.start();
  }

  let closed = false;
  return {
    db,
    secrets,
    providers,
    bindingSessions,
    worker,
    logger,
    now,
    autoKickWorker: options?.autoKickWorker ?? true,
    ...(options?.checkCustomProxy ? { checkCustomProxy: options.checkCustomProxy } : {}),
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      logger.info('runtime', 'Shutting down chat-gateway runtime');
      bindingSessions.closeAll();
      await worker.stop();
      if (ownsDb) db.close();
      logger.flush();
    },
  };
}
