import { DEFAULT_PORTS } from '@mg/shared/defaults';
import path from 'node:path';
import {
  INTERNAL_MAIL_SOURCE_KEY,
  createServiceLogger,
  loadRuntimeSecrets,
  parseTrustedProxyIps,
  type CanonicalEvent,
  type ChannelAliasSummary,
  type GatewayDeliveryStatusItem,
  type LoadRuntimeSecretsOptions,
  type MailboxSummary,
  type PushDispatchRequest,
  type PushDispatchResponse,
  type RuntimeSecrets,
  type ServiceLogger,
} from '@mg/shared';
import { resolveWebhookMaxBodyBytes, type AiPolicy } from '@mg/shared/contracts';
import type {
  GuardInstallation,
  GuardRemoteProbeResult,
  GuardSettings,
  GuardStatus,
  GuardTestResult,
} from '@mg/shared/contracts';
import { openWebhookHubDatabase, type WebhookHubDbHandle } from './db';
import { runAiPipeline, type AiPipelinePolicy, type AiPipelineResult } from './ai/pipeline';
import { classifyEventWithSystemOne, type SystemOneClassificationResult } from './ai/systemone';
import type { AiModule, AiTokenUsage, FetchLike } from './ai/types';
import type { PreparedAiRedaction } from './redaction/ai-safe-event';
import { startAuditRetentionWorker } from './audit/retention';
import type { GatewayDeliveryLookupOutcome } from './audit/delivery-status';
import { createMailDeduplicator } from './ingress/mail-dedup';

export class GatewayRequestError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number, options?: ErrorOptions) {
    super(message, options);
    this.name = 'GatewayRequestError';
    this.status = status;
  }
}

export interface ChannelsSyncResult {
  channels: ChannelAliasSummary[];
  fetchedAt: number | null;
  stale: boolean;
  error?: string;
}

export interface GatewayActionResult {
  status: number;
  data: Record<string, unknown>;
}

/** In-process chat-gateway seam used by the hub runtime and focused unit tests. */
export interface ChatGatewayPort {
  listChannels(options?: { force?: boolean }): Promise<ChannelsSyncResult>;
  dispatch(request: PushDispatchRequest, requestId: string): Promise<PushDispatchResponse>;
  retryDelivery(deliveryId: string): Promise<GatewayActionResult>;
  lookupDeliveries(params: {
    dispatchIds?: string[];
    eventIds?: string[];
  }): Promise<GatewayDeliveryLookupOutcome>;
}

export function createUnavailableChatGatewayPort(): ChatGatewayPort {
  return {
    listChannels: () => Promise.resolve({ channels: [], fetchedAt: null, stale: true }),
    dispatch: () =>
      Promise.reject(new GatewayRequestError('Chat gateway is not wired in this hub runtime')),
    retryDelivery: () =>
      Promise.resolve({
        status: 503,
        data: { ok: false, code: 'gateway_unavailable', error: 'Chat gateway is not wired' },
      }),
    lookupDeliveries: () =>
      Promise.resolve({ ok: false, offline: true, error: 'Chat gateway is not wired' }),
  };
}

export type { GatewayDeliveryStatusItem };

export interface MailboxDiscovery {
  sourceKey: typeof INTERNAL_MAIL_SOURCE_KEY;
  mailboxes: MailboxSummary[];
  fetchedAt: number | null;
}

/** In-process mail-source seam used by the hub runtime and focused unit tests. */
export interface MailSourcePort {
  listMailboxes(options?: { force?: boolean }): Promise<MailboxDiscovery>;
}

export function createUnavailableMailSourcePort(): MailSourcePort {
  return {
    listMailboxes: () =>
      Promise.resolve({
        sourceKey: INTERNAL_MAIL_SOURCE_KEY,
        mailboxes: [],
        fetchedAt: null,
      }),
  };
}
import {
  ingestInternalMail,
  type InternalMailIngestInput,
  type InternalMailIngestResult,
} from './ingress/internal-mail';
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
import {
  getDefaultProxyUrl,
  getGuardSettings,
  getSystemOneConfig,
  setGuardSettings,
} from './settings';
import { createOutboundFetch } from './outbound-proxy';
import { createHubAuthSecurity, type HubAuthSecurity } from './auth-security';
import { ServerEventBus } from './events';
import type { ProxyHealthMonitor } from './proxy-monitor';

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
  /** Checks connectivity and `/health` + `/detect` contract of a custom external Guard service. */
  probeRemote(url: string): Promise<GuardRemoteProbeResult>;
  /** Clears a load/inference cooldown and starts another background load or remote probe. */
  retry(): Promise<void>;
  /** Recognition on the active local or remote detector: placeholder-masked text plus offsets. */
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
  /** In-process chat-gateway port; production wires the concrete adapter in the launcher. */
  gateway?: ChatGatewayPort;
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
  /** In-process mail-collector port; production wires the concrete adapter in the launcher. */
  mailSources?: MailSourcePort;
  /** Trusted reverse-proxy IPs/CIDRs allowed to supply forwarded client IP headers. */
  trustedProxyIps?: readonly string[];
  /** Hard byte limit enforced before buffering/authenticating webhook requests. */
  webhookMaxBodyBytes?: number;
  /** Shared in-process broadcast bus for real-time console SSE events. */
  events?: ServerEventBus;
}

export interface AnalyzeEventOptions {
  promptPolicy?: AiPolicy;
  policy?: AiPipelinePolicy;
  module?: AiModule;
  fetchImpl?: FetchLike;
  /** Overrides the runtime detector for this analysis (tests inject deterministic detectors). */
  detector?: RedactionDetector;
  /** Reuses redaction produced earlier in the same event (e.g. Layer 1 System One). Caller owns vault disposal. */
  preparedRedaction?: PreparedAiRedaction;
  onUsage?: (usage: AiTokenUsage) => void;
}

export interface WebhookHubRuntime {
  readonly db: WebhookHubDbHandle;
  readonly secrets: RuntimeSecrets;
  readonly logger: ServiceLogger;
  readonly now: () => number;
  /** Base fetch used by tests and probes. */
  readonly fetchImpl: FetchLike;
  /** External AI, model-download and probe fetch honouring the saved global proxy. */
  readonly outboundFetch: FetchLike;
  readonly gateway: ChatGatewayPort;
  readonly mailSources: MailSourcePort;
  /** True when an injected `onEvent` sink replaces the built-in pipeline (tests). */
  readonly hasCustomEventSink: boolean;

  readonly guard: GuardController;
  readonly network: IngressNetworkController;
  readonly adminPort: number;
  readonly authSecurity: HubAuthSecurity;
  readonly trustedProxyIps: readonly string[];
  readonly webhookMaxBodyBytes: number;
  readonly events: ServerEventBus;
  /** Optional lightweight proxy health monitor (attached in composed server runtime). */
  proxyMonitor?: ProxyHealthMonitor;
  /** In-process internal-mail ingestion used by the mail collector outbox. */
  ingestMailEvent(input: InternalMailIngestInput): Promise<InternalMailIngestResult>;
  emitEvent(event: CanonicalEvent, context: WebhookHubEventContext): Promise<void>;
  processEvent(
    event: CanonicalEvent,
    context: WebhookHubEventContext,
  ): Promise<EventProcessingResult>;
  analyzeEvent(event: CanonicalEvent, options?: AnalyzeEventOptions): Promise<AiPipelineResult>;
  classifyFastPath(
    event: CanonicalEvent,
    options?: { retainRedaction?: boolean },
  ): Promise<SystemOneClassificationResult>;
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
  const db = openWebhookHubDatabase(dbPath);
  ensureBuiltInRedactionRules(db, now());
  const adminPort =
    options?.adminPort ?? Number(Bun.env.WEBHOOK_HUB_ADMIN_PORT ?? DEFAULT_PORTS.webhookHubAdmin);
  const trustedProxyIps =
    options?.trustedProxyIps ?? parseTrustedProxyIps(Bun.env.TRUSTED_PROXY_IPS);
  const webhookMaxBodyBytes = options?.webhookMaxBodyBytes ?? resolveWebhookMaxBodyBytes(Bun.env);
  const authSecurity = createHubAuthSecurity(db, secrets.encryptKey, { now });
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
    resolveProxyUrl: () => getDefaultProxyUrl(db, secrets.encryptKey),
  });
  const gateway = options?.gateway ?? createUnavailableChatGatewayPort();
  const mailSources = options?.mailSources ?? createUnavailableMailSourcePort();
  const events = options?.events ?? new ServerEventBus();

  let guardSettings = getGuardSettings(db);
  const guard: GuardController =
    options?.guard ??
    new GuardManager(secrets.dataDir, guardSettings, {
      fetchImpl: outboundFetch,
      remoteFetchImpl: runtimeFetch,
      onStatusChange: (status) => {
        events.emit({ type: 'guard.status', status });
      },
      // Release/cleanup/install anomalies never carry URLs or payloads into the log: only the
      // closed operation code reaches the operator, while status() keeps the user-facing reason.
      onError: (error) => {
        logger.warn('redaction', 'AstrLink Guard lifecycle operation failed', {
          code: guardOperationCode(error),
        });
      },
    });
  // Reconcile an opt-in whose local weights vanished between runs (remote mode stays enabled).
  if (guardSettings.enabled && !guard.status().installed && !guardSettings.remoteUrl) {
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
      fetchImpl: analyzeOptions?.fetchImpl ?? runtimeFetch,
      resolveGlobalProxyUrl: () => getDefaultProxyUrl(db, secrets.encryptKey),
      detector: analyzeOptions?.detector ?? resolveAiDetector(),
      preparedRedaction: analyzeOptions?.preparedRedaction,
      now,
      onUsage: analyzeOptions?.onUsage,
    });

  const classifyFastPath = async (
    event: CanonicalEvent,
    classifyOptions?: { retainRedaction?: boolean },
  ): Promise<SystemOneClassificationResult> =>
    classifyEventWithSystemOne(event, getSystemOneConfig(db, secrets.encryptKey), {
      detector: resolveAiDetector(),
      fetchImpl: runtimeFetch,
      resolveGlobalProxyUrl: () => getDefaultProxyUrl(db, secrets.encryptKey),
      now,
      retainRedaction: classifyOptions?.retainRedaction,
    });

  const processMail = createMailDeduplicator(db, now);
  const deps: EventProcessorDeps = {
    db,
    secrets,
    logger,
    now,
    gateway,
    analyzeEvent,
    classifyFastPath,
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
    outboundFetch,
    gateway,
    mailSources,
    hasCustomEventSink: options?.onEvent !== undefined,
    guard,
    network,
    adminPort,
    authSecurity,
    trustedProxyIps,
    webhookMaxBodyBytes,
    events,
    ingestMailEvent: (input) => ingestInternalMail(runtime, input, processMail),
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
    classifyFastPath,
    resolveAiDetector,
    close(): void {
      if (closed) return;
      closed = true;
      stopRetention();
      events.close();
      void Promise.resolve(guard.close()).catch(() => {
        logger.warn('redaction', 'AstrLink Guard shutdown failed', { code: 'guard_shutdown' });
      });
      db.close();
      logger.flush();
    },
  };
  return runtime;
}
