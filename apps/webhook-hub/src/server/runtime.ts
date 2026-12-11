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
import { runAiPipeline, type AiPipelinePolicy, type AiPipelineResult } from './ai/pipeline';
import type { AiModule, FetchLike } from './ai/types';
import { ensureBuiltInRedactionRules } from './redaction/rules';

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
  /** Fetch implementation used for AI calls (tests inject deterministic mocks). */
  fetchImpl?: FetchLike;
}

export interface AnalyzeEventOptions {
  policy?: AiPipelinePolicy;
  module?: AiModule;
  fetchImpl?: FetchLike;
}

export interface WebhookHubRuntime {
  readonly db: WebhookHubDbHandle;
  readonly secrets: RuntimeSecrets;
  readonly logger: ServiceLogger;
  readonly now: () => number;
  readonly fetchImpl: FetchLike;
  emitEvent(event: CanonicalEvent, context: WebhookHubEventContext): Promise<void>;
  analyzeEvent(event: CanonicalEvent, options?: AnalyzeEventOptions): Promise<AiPipelineResult>;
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
  ensureBuiltInRedactionRules(db, now());
  const runtimeFetch = options?.fetchImpl ?? fetch;

  let closed = false;
  return {
    db,
    secrets,
    logger,
    now,
    fetchImpl: runtimeFetch,
    async emitEvent(event, context): Promise<void> {
      if (options?.onEvent) {
        await options.onEvent(event, context);
      }
    },
    async analyzeEvent(event, analyzeOptions): Promise<AiPipelineResult> {
      return runAiPipeline(db, {
        event,
        encryptKey: secrets.encryptKey,
        policy: analyzeOptions?.policy,
        module: analyzeOptions?.module,
        fetchImpl: analyzeOptions?.fetchImpl ?? runtimeFetch,
        now,
      });
    },
    close(): void {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
