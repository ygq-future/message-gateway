import path from 'node:path';
import {
  loadRuntimeSecrets,
  type LoadRuntimeSecretsOptions,
  type RuntimeSecrets,
} from '@mg/shared';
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
  /** Whether `POST /internal/v1/dispatch` automatically kicks the worker. Defaults to `true`. */
  autoKickWorker?: boolean;
}

export interface ChatGatewayRuntime {
  readonly db: ChatGatewayDbHandle;
  readonly secrets: RuntimeSecrets;
  readonly providers: PushProviderRegistry;
  readonly worker: DeliveryWorker;
  readonly now: () => number;
  readonly autoKickWorker: boolean;
  close(): Promise<void>;
}

export function createChatGatewayRuntime(
  options?: CreateChatGatewayRuntimeOptions,
): ChatGatewayRuntime {
  const now = options?.now ?? (() => Date.now());
  const secrets = options?.secrets ?? loadRuntimeSecrets(options?.secretsOptions);
  const dbPath = options?.dbPath ?? path.join(secrets.dataDir, 'chat-gateway.db');
  const db = openChatGatewayDatabase(dbPath);

  const providers =
    options?.providers ??
    createDefaultProviderRegistry({
      fetch: options?.fetch,
      now,
      recordQuota: (input) => incrementDailyQuotaCounter(db, input),
    });

  const worker = new DeliveryWorker({
    db,
    providers,
    encryptKey: secrets.encryptKey,
    now,
    pollIntervalMs: options?.workerPollIntervalMs,
    maxAttempts: options?.workerMaxAttempts,
    backoffScheduleMs: options?.workerBackoffScheduleMs,
  });

  if (options?.startWorker) {
    worker.start();
  }

  let closed = false;
  return {
    db,
    secrets,
    providers,
    worker,
    now,
    autoKickWorker: options?.autoKickWorker ?? true,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      await worker.stop();
      db.close();
    },
  };
}
