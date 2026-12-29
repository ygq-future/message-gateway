import type { CanonicalEvent } from '@mg/shared';
import {
  AI_PIPELINE_STATUSES,
  type AiPipelinePolicy,
  type AiPipelineStatus,
  type AiPolicy,
} from '@mg/shared/contracts';
import type { WebhookHubDbHandle } from '../db';
import {
  buildAiSafeEvent,
  type AiSafeEvent,
  type PreparedAiRedaction,
} from '../redaction/ai-safe-event';
import { PlaceholderVault } from '../redaction/placeholder-vault';
import { RegexDetector, RedactionInputTooLargeError } from '../redaction/regex-detector';
import { listEnabledRedactionRules } from '../redaction/rules';
import type { FieldRedactionReport, RedactionDetector } from '../redaction/types';
import {
  AI_FAILURE_STATUSES,
  getAiFailureRetentionDays,
  recordAiFailure,
  type AiFailureStatus,
} from '../audit/ai-failures';
import { describeError } from '../errors';
import { createAiProviderFetch } from '../outbound-proxy';
import {
  getAiMasterSwitch,
  getAiPolicy,
  recordAiNodeUsage,
  resolveQualifiedAiProviders,
} from './providers';
import {
  includeVerificationDetails,
  restoreAiPatch,
  restoreAiPatchDetailed,
  type RestoredAiPatchDetailed,
} from './restore';
import { AI_REDACTION_WINDOW, triageModule } from './triage';
import {
  classifyAiError,
  type AiExchangeRecorder,
  type AiModule,
  type AiPatch,
  type AiProviderConfig,
  type AiTokenUsage,
  type FetchLike,
} from './types';

export { AI_PIPELINE_STATUSES, type AiPipelinePolicy, type AiPipelineStatus };

function isRecordableFailure(status: AiPipelineStatus): status is AiFailureStatus {
  return (AI_FAILURE_STATUSES as readonly AiPipelineStatus[]).includes(status);
}

export interface AiAttemptTrace {
  providerId: string;
  providerName: string;
  model: string;
  status: AiPipelineStatus;
  apiLatencyMs: number;
  error?: string;
}

export interface AiPipelineResult {
  status: AiPipelineStatus;
  policy: AiPipelinePolicy;
  aiEnabled: boolean;
  externalRequestMade: boolean;
  latencyMs: number;
  startedAt?: string;
  finishedAt?: string;
  redactionMs?: number;
  redactionReused?: boolean;
  apiLatencyMs?: number;
  restoreMs?: number;
  /** Placeholders restored locally; safe for templates and downstream dispatch. */
  patch?: AiPatch;
  /** Pre-restoration output exactly as returned by the provider's placeholder-safe copy. */
  rawPatch?: AiPatch;
  aiSafeEvent?: AiSafeEvent;
  reports?: FieldRedactionReport[];
  providerId?: string;
  providerName?: string;
  model?: string;
  attempts?: AiAttemptTrace[];
  tokenUsage?: AiTokenUsage;
  restoration?: RestoredAiPatchDetailed;
  error?: string;
}

export interface RunAiPipelineOptions {
  promptPolicy?: AiPolicy;
  event: CanonicalEvent;
  encryptKey: string;
  policy?: AiPipelinePolicy;
  fetchImpl?: FetchLike;
  /** Global proxy resolver used by providers in `inherit` mode. */
  resolveGlobalProxyUrl?: () => string | null;
  now?: () => number;
  module?: AiModule;
  /** Effective local detector (regex plus optional AstrLink Guard); defaults to regex-only. */
  detector?: RedactionDetector;
  /** Reuses redaction produced earlier in the same event (e.g. Layer 1 System One). Caller owns vault disposal. */
  preparedRedaction?: PreparedAiRedaction;
  onUsage?: (usage: AiTokenUsage) => void;
  /** When false (Dry-Run), never writes AI node usage counters or `ai_failures` audit rows. */
  recordSideEffects?: boolean;
  /** When true (Dry-Run), retains char-level restoration spans for diff visualization. */
  detailedRestoration?: boolean;
}

/**
 * Bypass AI pipeline: global/per-rule switch → local redaction → modular AI call → local restore.
 * Any failure degrades to `patch: undefined` so callers forward the original event untouched.
 */
export async function runAiPipeline(
  handle: WebhookHubDbHandle,
  options: RunAiPipelineOptions,
): Promise<AiPipelineResult> {
  const policy = options.policy ?? 'inherit';
  const now = options.now ?? Date.now;
  const base: Pick<AiPipelineResult, 'policy' | 'externalRequestMade' | 'latencyMs'> = {
    policy,
    externalRequestMade: false,
    latencyMs: 0,
  };

  const recordSideEffects = options.recordSideEffects ?? true;
  const detailedRestoration = options.detailedRestoration ?? false;

  if (policy === 'skip_fast_path') {
    return { ...base, status: 'skipped', aiEnabled: false };
  }

  const masterEnabled = getAiMasterSwitch(handle);
  if (!masterEnabled && policy !== 'force_on') {
    return {
      ...base,
      status: 'skipped',
      aiEnabled: false,
      ...(!recordSideEffects ? { error: 'AI master switch is off' } : {}),
    };
  }
  const aiEnabled = true;

  let providers: AiProviderConfig[];
  try {
    providers = resolveQualifiedAiProviders(handle, options.encryptKey);
  } catch (err) {
    return {
      ...base,
      status: 'provider_error',
      aiEnabled: true,
      error: `AI provider configuration is unreadable: ${describeError(err)}`,
    };
  }
  if (providers.length === 0) {
    return { ...base, status: 'no_provider', aiEnabled: true };
  }

  const startedAt = now();
  const startedAtIso = new Date(startedAt).toISOString();
  let vault: PlaceholderVault | undefined;
  let externalRequestMade = false;
  let aiSafeEvent: AiSafeEvent | undefined;
  let reports: FieldRedactionReport[] | undefined;
  let tokenUsage: AiTokenUsage | undefined;
  let redactionMs: number | undefined;
  let redactionReused = false;
  let apiLatencyMs: number | undefined;
  let restoreMs: number | undefined;
  const attempts: AiAttemptTrace[] = [];
  const capture: AiExchangeRecorder | undefined =
    recordSideEffects && getAiFailureRetentionDays(handle) > 0
      ? { systemPrompt: '', userMessage: '' }
      : undefined;
  const captureUsage = (usage: AiTokenUsage): void => {
    tokenUsage = usage;
    options.onUsage?.(usage);
  };

  // Lifetime counters are attributed to the node that actually ran, whichever priority slot it
  // holds. A node only counts when a request left the host.
  const recordUsage = (providerId: string, success: boolean, ranExternal: boolean): void => {
    if (!recordSideEffects) return;
    try {
      recordAiNodeUsage(handle, {
        providerId,
        externalRequestMade: ranExternal,
        success,
        ...(tokenUsage ? { tokenUsage } : {}),
        nowMs: now(),
      });
    } catch (error) {
      console.warn(
        'Unable to record AI node usage',
        providerId,
        error instanceof Error ? error.name : 'storage error',
      );
    }
  };

  const recordCandidateFailure = (
    provider: AiProviderConfig,
    status: AiPipelineStatus,
    latencyMs: number,
    error: string,
  ): void => {
    if (capture && externalRequestMade && isRecordableFailure(status)) {
      try {
        recordAiFailure(handle, {
          kind: 'analysis',
          status,
          provider: { id: provider.id, name: provider.name, model: provider.model },
          eventId: options.event.eventId,
          sourceKey: options.event.sourceKey,
          httpStatus: capture.rawResponse?.status,
          latencyMs,
          error,
          systemPrompt: capture.systemPrompt,
          userMessage: capture.userMessage,
          rawResponse: capture.rawResponse?.body,
          providerApiKey: provider.apiKey,
          encryptKey: options.encryptKey,
          nowMs: now(),
        });
      } catch (recordError) {
        console.warn(
          'Unable to store AI failure history',
          options.event.eventId,
          recordError instanceof Error ? recordError.name : 'storage error',
        );
      }
    }
    recordUsage(provider.id, false, externalRequestMade);
  };

  const failureResult = (
    providerId: string | undefined,
    status: AiPipelineStatus,
    latencyMs: number,
    error: string,
    rawPatch?: AiPatch,
    restoration?: RestoredAiPatchDetailed,
  ): AiPipelineResult => {
    const lastAttempt = attempts[attempts.length - 1];
    const finishedAtMs = now();
    return {
      ...base,
      status,
      aiEnabled,
      externalRequestMade,
      latencyMs,
      startedAt: startedAtIso,
      finishedAt: new Date(finishedAtMs).toISOString(),
      ...(redactionMs !== undefined ? { redactionMs } : {}),
      redactionReused,
      ...(apiLatencyMs !== undefined ? { apiLatencyMs } : {}),
      ...(restoreMs !== undefined ? { restoreMs } : {}),
      aiSafeEvent,
      reports,
      ...(providerId ? { providerId } : {}),
      ...(lastAttempt ? { providerName: lastAttempt.providerName, model: lastAttempt.model } : {}),
      ...(attempts.length > 0 ? { attempts: [...attempts] } : {}),
      tokenUsage,
      rawPatch,
      ...(restoration ? { restoration } : {}),
      error,
    };
  };

  const ownsVault = options.preparedRedaction === undefined;
  try {
    let activeVault: PlaceholderVault;
    if (options.preparedRedaction) {
      activeVault = options.preparedRedaction.vault;
      vault = activeVault;
      aiSafeEvent = options.preparedRedaction.aiSafeEvent;
      reports = options.preparedRedaction.reports;
      redactionReused = true;
      redactionMs = 0;
    } else {
      const redactionStartedAt = now();
      const detector = options.detector ?? new RegexDetector(listEnabledRedactionRules(handle));
      activeVault = new PlaceholderVault();
      vault = activeVault;
      const built = await buildAiSafeEvent(
        options.event,
        detector,
        activeVault,
        AI_REDACTION_WINDOW,
      );
      redactionMs = Math.max(0, now() - redactionStartedAt);
      aiSafeEvent = built.aiSafeEvent;
      reports = built.reports;
    }

    const promptPolicy = options.promptPolicy ?? getAiPolicy(handle);
    let lastErrorStatus: AiPipelineStatus = 'provider_error';
    let lastErrorText = 'All qualified AI providers failed';
    let lastProviderId: string | undefined;
    let lastRawPatch: AiPatch | undefined;
    let lastRestoration: RestoredAiPatchDetailed | undefined;

    for (const provider of providers) {
      lastProviderId = provider.id;
      tokenUsage = undefined;
      if (capture) {
        capture.systemPrompt = '';
        capture.userMessage = '';
        capture.rawResponse = undefined;
      }
      externalRequestMade = true;
      let patch: AiPatch;
      const attemptApiStartedAt = now();
      try {
        const providerFetch = createAiProviderFetch({
          fetchImpl: options.fetchImpl ?? fetch,
          proxyMode: provider.proxyMode,
          proxyUrl: provider.proxyUrl,
          ...(options.resolveGlobalProxyUrl
            ? { resolveGlobalProxyUrl: options.resolveGlobalProxyUrl }
            : {}),
        });
        patch = await (options.module ?? triageModule).run(aiSafeEvent, {
          provider,
          policy: promptPolicy,
          fetchImpl: providerFetch,
          now,
          onUsage: captureUsage,
          ...(capture ? { capture } : {}),
        });
      } catch (err) {
        apiLatencyMs = Math.max(0, now() - attemptApiStartedAt);
        const status = classifyAiError(err);
        const errorText = describeError(err);
        attempts.push({
          providerId: provider.id,
          providerName: provider.name,
          model: provider.model,
          status,
          apiLatencyMs,
          error: errorText,
        });
        recordCandidateFailure(provider, status, now() - startedAt, errorText);
        lastErrorStatus = status;
        lastErrorText = errorText;
        lastRawPatch = undefined;
        lastRestoration = undefined;
        continue;
      }

      apiLatencyMs = Math.max(0, now() - attemptApiStartedAt);
      const forDelivery = includeVerificationDetails(patch, reports, options.event);
      const restoreStartedAt = now();
      const restoredDetailed = detailedRestoration
        ? restoreAiPatchDetailed(activeVault, forDelivery)
        : undefined;
      const restored = restoredDetailed ?? restoreAiPatch(activeVault, forDelivery);
      const finishedAtMs = now();
      restoreMs = Math.max(0, finishedAtMs - restoreStartedAt);
      const latencyMs = Math.max(0, finishedAtMs - startedAt);
      const finishedAtIso = new Date(finishedAtMs).toISOString();
      if (restored.corrupted.length > 0) {
        const errorText = `AI corrupted ${restored.corrupted.length} placeholder token(s)`;
        attempts.push({
          providerId: provider.id,
          providerName: provider.name,
          model: provider.model,
          status: 'corrupted_placeholder',
          apiLatencyMs,
          error: errorText,
        });
        recordCandidateFailure(provider, 'corrupted_placeholder', latencyMs, errorText);
        lastErrorStatus = 'corrupted_placeholder';
        lastErrorText = errorText;
        lastRawPatch = patch;
        lastRestoration = restoredDetailed?.detailed;
        continue;
      }

      attempts.push({
        providerId: provider.id,
        providerName: provider.name,
        model: provider.model,
        status: 'ok',
        apiLatencyMs,
      });
      recordUsage(provider.id, true, true);
      return {
        ...base,
        status: 'ok',
        aiEnabled,
        externalRequestMade,
        latencyMs,
        startedAt: startedAtIso,
        finishedAt: finishedAtIso,
        ...(redactionMs !== undefined ? { redactionMs } : {}),
        redactionReused,
        ...(apiLatencyMs !== undefined ? { apiLatencyMs } : {}),
        ...(restoreMs !== undefined ? { restoreMs } : {}),
        aiSafeEvent,
        reports,
        providerId: provider.id,
        providerName: provider.name,
        model: provider.model,
        ...(attempts.length > 0 ? { attempts: [...attempts] } : {}),
        tokenUsage,
        rawPatch: patch,
        patch: restored.patch,
        ...(restoredDetailed ? { restoration: restoredDetailed.detailed } : {}),
      };
    }

    return failureResult(
      lastProviderId,
      lastErrorStatus,
      now() - startedAt,
      lastErrorText,
      lastRawPatch,
      lastRestoration,
    );
  } catch (err) {
    const errorText =
      err instanceof RedactionInputTooLargeError
        ? err.message
        : `Local redaction failed: ${describeError(err)}`;
    return failureResult(providers[0]?.id, 'redaction_error', now() - startedAt, errorText);
  } finally {
    if (ownsVault) vault?.destroy();
  }
}
