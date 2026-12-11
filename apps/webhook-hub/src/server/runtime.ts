import path from 'node:path';
import {
  createServiceLogger,
  loadRuntimeSecrets,
  type CanonicalEvent,
  type LoadRuntimeSecretsOptions,
  type RuntimeSecrets,
  type ServiceLogger,
} from '@mg/shared';
import { openWebhookHubDatabase, type WebhookHubDbHandle } from './db';

export interface WebhookHubEventContext {
  origin: 'hook' | 'internal';
  sourceKey: string;
  sourceId?: string;
  receivedAt: string;
  clientIp?: string;
  dedupKey?: string;
  rawBody?: Buffer;
  contentType?: string | null;
}

export type WebhookHubEventSink = (
  event: CanonicalEvent,
  context: WebhookHubEventContext,
) => void | Promise<void>;

export interface CreateWebhookHubRuntimeOptions {
  /** Path to `webhook-hub.db` or `':memory:'`. Defaults to `<secrets.dataDir>/webhook-hub.db`. */
  dbPath?: string;
  /** Pre-loaded runtime secrets (useful for deterministic testing). */
  secrets?: RuntimeSecrets;
  /** Options forwarded to `loadRuntimeSecrets` when `secrets` is omitted. */
  secretsOptions?: LoadRuntimeSecretsOptions;
  /** Optional downstream event sink; later slices attach routing, audit and dispatch here. */
  onEvent?: WebhookHubEventSink;
  /** Custom clock returning Unix epoch milliseconds. */
  now?: () => number;
  /** Custom structured logger. */
  logger?: ServiceLogger;
}

export interface WebhookHubRuntime {
  readonly db: WebhookHubDbHandle;
  readonly secrets: RuntimeSecrets;
  readonly logger: ServiceLogger;
  readonly now: () => number;
  emitEvent(event: CanonicalEvent, context: WebhookHubEventContext): Promise<void>;
  close(): void;
}

export function createWebhookHubRuntime(
  options?: CreateWebhookHubRuntimeOptions,
): WebhookHubRuntime {
  const now = options?.now ?? (() => Date.now());
  const logger = options?.logger ?? createServiceLogger({ service: 'webhook-hub', now });
  const secrets = options?.secrets ?? loadRuntimeSecrets(options?.secretsOptions);
  const dbPath = options?.dbPath ?? path.join(secrets.dataDir, 'webhook-hub.db');
  const db = openWebhookHubDatabase(dbPath);

  let closed = false;
  return {
    db,
    secrets,
    logger,
    now,
    async emitEvent(event, context): Promise<void> {
      if (options?.onEvent) {
        await options.onEvent(event, context);
      }
    },
    close(): void {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
