import { DEFAULT_PORTS } from '@mg/shared/defaults';
import path from 'node:path';
import {
  createServiceLogger,
  getPeer as getSharedPeer,
  loadRuntimeSecrets,
  type CanonicalEvent,
  type LoadRuntimeSecretsOptions,
  type RuntimeSecrets,
  type ServiceLogger,
} from '@mg/shared';
import type { AiPolicy } from '../ai-policy';
import type { GuardInstallation, GuardSettings, GuardStatus, GuardTestResult } from '../guard';
import { openWebhookHubDatabase, type WebhookHubDbHandle } from './db';
import { runAiPipeline, type AiPipelinePolicy, type AiPipelineResult } from './ai/pipeline';
import type { AiModule, AiTokenUsage, FetchLike } from './ai/types';
import { startAuditRetentionWorker } from './audit/retention';
import { DEFAULT_GATEWAY_BASE_URL, DEFAULT_MAIL_COLLECTOR_URL } from '../defaults';
import { GatewayClient } from './gateway/client';
import { MailCallbackClient } from './mail-queue/callback';
import { createMailQueue, type MailQueueController } from './mail-queue';
import { MailSourceClient, type ResolvePeer } from './sources/internal';
import {
  processEvent as runEventProcessor,
  type EventProcessingContext,
  type EventProcessingResult,
  type EventProcessorDeps,
} from './processing/pipeline';
import { GuardManager } from './redaction/astrlink-guard/manager';
import { GuardModelError } from './redaction/astrlink-guard/model-store';
import { GuardedRedactionDetector } from './redaction/guarded-detector';
import { RegexDetector } from './redaction/regex-detector';
import { listEnabledRedactionRules, ensureBuiltInRedactionRules } from './redaction/rules';
import type { RedactionDetector } from './redaction/types';
import {
  createIngressNetwork,
  type IngressBindTarget,
  type IngressNetworkController,
  type NetworkInterfaceAddress,
} from './network';
import { getDefaultProxyUrl, getGuardSettings, setGuardSettings } from './settings';
import { createOutboundFetch } from './outbound-proxy';

/**
 * Runtime seam for the optional AstrLink Guard lifecycle. `GuardManager` satisfies this
 * structurally; tests inject fakes to avoid touching model files or ONNX sessions.
 */
export interface GuardController {
  /** Applies settings synchronously; enabling an installed model starts a background load. */
  configure(settings: GuardSettings): void;
  status(): GuardStatus;
  /** Server directory and pinned file links for manual installation. */
  installation(): GuardInstallation;
  /** Downloads the pinned weights from the official source in the background with byte progress. */
  download(): Promise<void>;
  /** Verifies operator-placed weights and publishes the install; never fetches from the network. */
  install(): Promise<void>;
  /** Clears a load/inference cooldown and starts another background load attempt. */
  retry(): Promise<void>;
  /** Local recognition on the real detector: placeholder-masked text plus offset reports. */
  test(text: string): Promise<GuardTestResult>;
  delete(): Promise<void>;
  close(): Promise<void>;
  readonly detector: RedactionDetector | undefined;
}

const GUARD_MODEL_CODES = {
  download: 'guard_model_download',
  verification: 'guard_model_verification',
  storage: 'guard_model_storage',
} as const;

/** Lifecycle failures become closed operation codes; raw messages may embed URLs or payloads. */
function guardOperationCode(error: unknown): string {
  if (error instanceof GuardModelError) return GUARD_MODEL_CODES[error.kind];
  return 'guard_lifecycle';
}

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
  /**
   * Base fetch used for AI, Guard downloads and Chat Gateway calls (tests inject deterministic
   * mocks). External AI/model requests add the persisted global proxy on top of this; paired
   * gateway and mail-collector calls stay direct.
   */
  fetchImpl?: FetchLike;
  /** Default Chat Gateway base URL when `system_settings.gateway.baseUrl` is unset. */
  gatewayBaseUrl?: string;
  /** Chat Gateway HTTP timeout in milliseconds. */
  gatewayTimeoutMs?: number;
  /** Audit retention sweep interval; defaults to one hour. */
  auditRetentionIntervalMs?: number;
  /** Disables the background audit retention worker (tests may run passes manually). */
  disableAuditRetention?: boolean;
  /** Overrides the AstrLink Guard manager (tests inject a fake lifecycle controller). */
  guard?: GuardController;
  /** Injectable NIC discovery for deterministic network-settings tests. */
  networkInterfaces?: () => NetworkInterfaceAddress[];
  /** Rebind hook owned by the server entry; route-only test runtimes omit it. */
  applyIngressBind?: (target: IngressBindTarget) => Promise<void>;
  /** Env/explicit bind used only when no operator network settings were persisted. */
  defaultPublicBind?: IngressBindTarget;
  /** Admin/internal listener port shown to operators; never changed by network settings. */
  adminPort?: number;
  /** Federation peer resolver; defaults to `@mg/shared` `getPeer` (tests inject a stub). */
  resolvePeer?: ResolvePeer;
  /** Mail Collector callback base URL when no paired peer exists; defaults to `:3100`. */
  mailCollectorBaseUrl?: string;
  /** Mail status callback HTTP timeout in milliseconds. */
  mailCallbackTimeoutMs?: number;
  /** Internal mail queue poll interval; tests may shorten it. */
  mailQueuePollIntervalMs?: number;
  /** Disables the background mail queue worker (tests drive `flush` manually). */
  disableMailQueueWorker?: boolean;
}

export interface AnalyzeEventOptions {
  promptPolicy?: AiPolicy;
  policy?: AiPipelinePolicy;
  module?: AiModule;
  fetchImpl?: FetchLike;
  /** Overrides the runtime detector for this analysis (tests inject deterministic detectors). */
  detector?: RedactionDetector;
  onUsage?: (usage: AiTokenUsage) => void;
}

export interface WebhookHubRuntime {
  readonly db: WebhookHubDbHandle;
  readonly secrets: RuntimeSecrets;
  readonly logger: ServiceLogger;
  readonly now: () => number;
  /** Base fetch without proxy handling, used by internal/paired-service clients. */
  readonly fetchImpl: FetchLike;
  /** External AI, model-download and probe fetch honouring the saved global proxy. */
  readonly outboundFetch: FetchLike;
  readonly gateway: GatewayClient;
  readonly mailSources: MailSourceClient;
  /** Durable internal-mail queue: enqueue, stats, callback re-arm and manual kicks. */
  readonly mailQueue: MailQueueController;
  /**
   * True when an injected `onEvent` sink replaces the built-in pipeline. There is then no audit and
   * no routing outcome to report, so internal mail runs inline against the sink and no callback is
   * promised. Production never sets this.
   */
  readonly inlineInternalMail: boolean;

  readonly guard: GuardController;
  readonly network: IngressNetworkController;
  readonly adminPort: number;
  readonly defaultGatewayBaseUrl: string;
  readonly resolvePeer: ResolvePeer;
  emitEvent(event: CanonicalEvent, context: WebhookHubEventContext): Promise<void>;
  processEvent(
    event: CanonicalEvent,
    context: WebhookHubEventContext,
  ): Promise<EventProcessingResult>;
  analyzeEvent(event: CanonicalEvent, options?: AnalyzeEventOptions): Promise<AiPipelineResult>;
  /** Effective local detector: regex rules plus AstrLink Guard when enabled and installed. */
  resolveAiDetector(): RedactionDetector;
  close(): void;
}

export function createWebhookHubRuntime(
  options?: CreateWebhookHubRuntimeOptions,
): WebhookHubRuntime {
  const now = options?.now ?? (() => Date.now());
  const logger = options?.logger ?? createServiceLogger({ service: 'webhook-hub', now });
  const secrets = options?.secrets ?? loadRuntimeSecrets(options?.secretsOptions);
  const dbPath = options?.dbPath ?? path.join(secrets.dataDir, 'webhook-hub.db');
  const db = openWebhookHubDatabase(dbPath, { encryptKey: secrets.encryptKey });
  ensureBuiltInRedactionRules(db, now());
  const adminPort =
    options?.adminPort ?? Number(Bun.env.WEBHOOK_HUB_ADMIN_PORT ?? DEFAULT_PORTS.webhookHubAdmin);
  const network = createIngressNetwork({
    db,
    now,
    ...(options?.networkInterfaces ? { interfaces: options.networkInterfaces } : {}),
    ...(options?.applyIngressBind ? { applyBind: options.applyIngressBind } : {}),
    ...(options?.defaultPublicBind ? { defaultBind: options.defaultPublicBind } : {}),
  });
  const runtimeFetch = options?.fetchImpl ?? fetch;
  const outboundFetch = createOutboundFetch({
    fetchImpl: runtimeFetch,
    resolveProxyUrl: () => getDefaultProxyUrl(db),
  });
  const resolvePeer: ResolvePeer =
    options?.resolvePeer ?? ((serviceId) => getSharedPeer(serviceId));
  const defaultGatewayBaseUrl =
    options?.gatewayBaseUrl ?? Bun.env.CHAT_GATEWAY_URL ?? DEFAULT_GATEWAY_BASE_URL;
  const gateway = new GatewayClient({
    handle: db,
    internalApiToken: secrets.internalApiToken,
    fetchImpl: runtimeFetch,
    now,
    defaultBaseUrl: defaultGatewayBaseUrl,
    resolvePeer,
    ...(options?.gatewayTimeoutMs !== undefined ? { timeoutMs: options.gatewayTimeoutMs } : {}),
  });
  const mailSources = new MailSourceClient({
    resolvePeer,
    fetchImpl: runtimeFetch,
    now,
  });
  const defaultMailCollectorUrl =
    options?.mailCollectorBaseUrl ?? Bun.env.MAIL_COLLECTOR_URL ?? DEFAULT_MAIL_COLLECTOR_URL;
  const mailCallbacks = new MailCallbackClient({
    fetchImpl: runtimeFetch,
    resolveTarget: () => {
      const peer = resolvePeer('mail-collector');
      if (peer) return { url: peer.url, token: peer.token };
      return { url: defaultMailCollectorUrl, token: secrets.internalApiToken };
    },
    ...(options?.mailCallbackTimeoutMs !== undefined
      ? { timeoutMs: options.mailCallbackTimeoutMs }
      : {}),
  });

  let guardSettings = getGuardSettings(db);
  const guard: GuardController =
    options?.guard ??
    new GuardManager(secrets.dataDir, guardSettings, {
      fetchImpl: outboundFetch,
      // Release/cleanup/install anomalies never carry URLs or payloads into the log: only the
      // closed operation code reaches the operator, while status() keeps the user-facing reason.
      onError: (error) => {
        logger.warn('redaction', 'AstrLink Guard lifecycle operation failed', {
          code: guardOperationCode(error),
        });
      },
    });
  // Reconcile an opt-in whose weights vanished between runs: never stay "enabled" without a
  // model, and persist the correction so the next boot and the admin card agree.
  if (guardSettings.enabled && !guard.status().installed) {
    guardSettings = setGuardSettings(db, { ...guardSettings, enabled: false }, now());
  }
  guard.configure(guardSettings);

  /**
   * Rules are re-read per call so operator toggles apply immediately; the guard is resolved lazily
   * so a disabled or uninstalled model adds no work at all.
   */
  const resolveAiDetector = (): RedactionDetector =>
    new GuardedRedactionDetector({
      regex: new RegexDetector(listEnabledRedactionRules(db)),
      guard: () => guard.detector,
      onGuardError: () => {
        logger.warn('redaction', 'AstrLink Guard inference failed; using regex-only redaction', {
          code: 'guard_inference',
        });
      },
    });

  const analyzeEvent = async (
    event: CanonicalEvent,
    analyzeOptions?: AnalyzeEventOptions,
  ): Promise<AiPipelineResult> =>
    runAiPipeline(db, {
      event,
      encryptKey: secrets.encryptKey,
      policy: analyzeOptions?.policy,
      promptPolicy: analyzeOptions?.promptPolicy,
      module: analyzeOptions?.module,
      fetchImpl: analyzeOptions?.fetchImpl ?? outboundFetch,
      detector: analyzeOptions?.detector ?? resolveAiDetector(),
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

  const mailQueue = createMailQueue({
    db,
    encryptKey: secrets.encryptKey,
    now,
    logger,
    callbacks: mailCallbacks,
    processEvent: (event, context) => runEventProcessor(deps, event, context),
    autoStart: options?.disableMailQueueWorker !== true,
    ...(options?.mailQueuePollIntervalMs !== undefined
      ? { pollIntervalMs: options.mailQueuePollIntervalMs }
      : {}),
  });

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
    outboundFetch,
    gateway,
    mailSources,
    mailQueue,
    inlineInternalMail: options?.onEvent !== undefined,
    guard,
    network,
    adminPort,
    defaultGatewayBaseUrl,
    resolvePeer,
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
    resolveAiDetector,
    close(): void {
      if (closed) return;
      closed = true;
      stopRetention();
      // Stops the queue timer so no new work is claimed. Graceful draining belongs to the server
      // entry, which awaits `mailQueue.stop()` before calling this; an abrupt close keeps the
      // handle synchronous, and any interrupted job stays `processing` for restart recovery.
      void mailQueue.stop().catch(() => {
        logger.warn('internal', 'Mail queue shutdown failed', { code: 'mail_queue_shutdown' });
      });
      void Promise.resolve(guard.close()).catch(() => {
        logger.warn('redaction', 'AstrLink Guard shutdown failed', { code: 'guard_shutdown' });
      });
      db.close();
      logger.flush();
    },
  };
  return runtime;
}
