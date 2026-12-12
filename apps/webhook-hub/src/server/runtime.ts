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
import type { AiModule, AiTokenUsage, FetchLike } from './ai/types';
import { startAuditRetentionWorker } from './audit/retention';
import { GatewayClient } from './gateway/client';
import {
  processEvent as runEventProcessor,
  type EventProcessingContext,
  type EventProcessingResult,
  type EventProcessorDeps,
} from './processing/pipeline';
import { ensureBuiltInRedactionRules } from './redaction/rules';
import { DEFAULT_GATEWAY_BASE_URL } from './settings';

export type WebhookHubEventContext = EventProcessingContext;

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
  /**
   * Optional downstream event sink. When provided it replaces the built-in routing/audit/dispatch
   * pipeline (used by focused ingress tests); production always runs the built-in pipeline.
   */
  onEvent?: WebhookHubEventSink;
  /** Custom clock returning Unix epoch milliseconds. */
  now?: () => number;
  /** Custom structured logger. */
  logger?: ServiceLogger;
  /** Fetch implementation used for AI and Chat Gateway calls (tests inject deterministic mocks). */
  fetchImpl?: FetchLike;
  /** Default Chat Gateway base URL when `system_settings.gateway.baseUrl` is unset. */
  gatewayBaseUrl?: string;
  /** Chat Gateway HTTP timeout in milliseconds. */
  gatewayTimeoutMs?: number;
  /** Audit retention sweep interval; defaults to one hour. */
  auditRetentionIntervalMs?: number;
  /** Disables the background audit retention worker (tests may run passes manually). */
  disableAuditRetention?: boolean;
}

export interface AnalyzeEventOptions {
  policy?: AiPipelinePolicy;
  module?: AiModule;
  fetchImpl?: FetchLike;
  onUsage?: (usage: AiTokenUsage) => void;
}

export interface WebhookHubRuntime {
  readonly db: WebhookHubDbHandle;
  readonly secrets: RuntimeSecrets;
  readonly logger: ServiceLogger;
  readonly now: () => number;
  readonly fetchImpl: FetchLike;
  readonly gateway: GatewayClient;
  readonly defaultGatewayBaseUrl: string;
  emitEvent(event: CanonicalEvent, context: WebhookHubEventContext): Promise<void>;
  processEvent(
    event: CanonicalEvent,
    context: WebhookHubEventContext,
  ): Promise<EventProcessingResult>;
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
  const defaultGatewayBaseUrl =
    options?.gatewayBaseUrl ?? Bun.env.CHAT_GATEWAY_URL ?? DEFAULT_GATEWAY_BASE_URL;
  const gateway = new GatewayClient({
    handle: db,
    internalApiToken: secrets.internalApiToken,
    fetchImpl: runtimeFetch,
    now,
    defaultBaseUrl: defaultGatewayBaseUrl,
    ...(options?.gatewayTimeoutMs !== undefined ? { timeoutMs: options.gatewayTimeoutMs } : {}),
  });

  const analyzeEvent = async (
    event: CanonicalEvent,
    analyzeOptions?: AnalyzeEventOptions,
  ): Promise<AiPipelineResult> =>
    runAiPipeline(db, {
      event,
      encryptKey: secrets.encryptKey,
      policy: analyzeOptions?.policy,
      module: analyzeOptions?.module,
      fetchImpl: analyzeOptions?.fetchImpl ?? runtimeFetch,
      now,
      onUsage: analyzeOptions?.onUsage,
    });

  const deps: EventProcessorDeps = {
    db,
    secrets,
    logger,
    now,
    gateway,
    analyzeEvent,
  };

  const stopRetention =
    options?.disableAuditRetention === true
      ? () => {}
      : startAuditRetentionWorker({
          db,
          now,
          logger,
          ...(options?.auditRetentionIntervalMs !== undefined
            ? { intervalMs: options.auditRetentionIntervalMs }
            : {}),
        });

  let closed = false;
  const runtime: WebhookHubRuntime = {
    db,
    secrets,
    logger,
    now,
    fetchImpl: runtimeFetch,
    gateway,
    defaultGatewayBaseUrl,
    async emitEvent(event, context): Promise<void> {
      if (options?.onEvent) {
        await options.onEvent(event, context);
        return;
      }
      await runEventProcessor(deps, event, context);
    },
    async processEvent(event, context): Promise<EventProcessingResult> {
      return runEventProcessor(deps, event, context);
    },
    analyzeEvent,
    close(): void {
      if (closed) return;
      closed = true;
      stopRetention();
      db.close();
    },
  };
  return runtime;
}
