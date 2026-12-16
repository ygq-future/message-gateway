import type { CanonicalEvent } from '@mg/shared';
import type { AiPolicy } from '../../ai-policy';
import type { WebhookHubDbHandle } from '../db';
import { buildAiSafeEvent, type AiSafeEvent } from '../redaction/ai-safe-event';
import { PlaceholderVault } from '../redaction/placeholder-vault';
import { RegexDetector, RedactionInputTooLargeError } from '../redaction/regex-detector';
import { listEnabledRedactionRules } from '../redaction/rules';
import type { FieldRedactionReport, RedactionDetector, SafeEventField } from '../redaction/types';
import {
  AI_FAILURE_STATUSES,
  getAiFailureRetentionDays,
  recordAiFailure,
  type AiFailureStatus,
} from '../audit/ai-failures';
import {
  markRedactionMappingsRestored,
  recordRedactionMappings,
} from '../audit/redaction-mappings';
import { describeError } from '../errors';
import {
  getAiMasterSwitch,
  getAiPolicy,
  recordAiNodeUsage,
  resolveActiveAiProvider,
} from './providers';
import { includeVerificationCode, restoreAiPatch } from './restore';
import { triageModule } from './triage';
import {
  classifyAiError,
  type AiExchangeRecorder,
  type AiModule,
  type AiPatch,
  type AiTokenUsage,
  type FetchLike,
} from './types';

export type AiPipelinePolicy = 'inherit' | 'force_on' | 'skip_fast_path';

export const AI_PIPELINE_STATUSES = [
  'ok',
  'skipped',
  'no_provider',
  ...AI_FAILURE_STATUSES,
  'redaction_error',
  'provider_error',
] as const;
export type AiPipelineStatus = (typeof AI_PIPELINE_STATUSES)[number];

function isRecordableFailure(status: AiPipelineStatus): status is AiFailureStatus {
  return (AI_FAILURE_STATUSES as readonly AiPipelineStatus[]).includes(status);
}

export interface AiPipelineResult {
  status: AiPipelineStatus;
  policy: AiPipelinePolicy;
  aiEnabled: boolean;
  externalRequestMade: boolean;
  latencyMs: number;
  /** Placeholders restored locally; safe for templates and downstream dispatch. */
  patch?: AiPatch;
  /** Pre-restoration output exactly as returned by the provider's placeholder-safe copy. */
  rawPatch?: AiPatch;
  aiSafeEvent?: AiSafeEvent;
  reports?: FieldRedactionReport[];
  providerId?: string;
  tokenUsage?: AiTokenUsage;
  error?: string;
}

export interface RunAiPipelineOptions {
  promptPolicy?: AiPolicy;
  event: CanonicalEvent;
  encryptKey: string;
  policy?: AiPipelinePolicy;
  fetchImpl?: FetchLike;
  now?: () => number;
  module?: AiModule;
  /** Effective local detector (regex plus optional AstrLink Guard); defaults to regex-only. */
  detector?: RedactionDetector;
  onUsage?: (usage: AiTokenUsage) => void;
}

/** Placeholder-safe field text exactly as the external model receives it, keyed by report field. */
function safeTextByField(event: AiSafeEvent): Map<string, string> {
  const fields: Record<SafeEventField, string> = {
    title: event.title,
    content: event.content,
    'sender.name': event.sender.name ?? '',
    'sender.address': event.sender.address ?? '',
    'sender.platformId': event.sender.platformId ?? '',
  };
  return new Map(Object.entries(fields));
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

  if (policy === 'skip_fast_path') {
    return { ...base, status: 'skipped', aiEnabled: false };
  }

  const masterEnabled = getAiMasterSwitch(handle);
  if (!masterEnabled && policy !== 'force_on') {
    return { ...base, status: 'skipped', aiEnabled: false };
  }
  const aiEnabled = true;

  let provider;
  try {
    provider = resolveActiveAiProvider(handle, options.encryptKey);
  } catch (err) {
    return {
      ...base,
      status: 'provider_error',
      aiEnabled: true,
      error: `AI provider configuration is unreadable: ${describeError(err)}`,
    };
  }
  if (!provider) {
    return { ...base, status: 'no_provider', aiEnabled: true };
  }

  const startedAt = now();
  let vault: PlaceholderVault | undefined;
  let externalRequestMade = false;
  let aiSafeEvent: AiSafeEvent | undefined;
  let reports: FieldRedactionReport[] | undefined;
  let tokenUsage: AiTokenUsage | undefined;
  const capture: AiExchangeRecorder | undefined =
    getAiFailureRetentionDays(handle) > 0 ? { systemPrompt: '', userMessage: '' } : undefined;
  const captureUsage = (usage: AiTokenUsage): void => {
    tokenUsage = usage;
    options.onUsage?.(usage);
  };

  // Lifetime counters are attributed to the node that actually ran, whichever priority slot it
  // holds. A node only counts when a request left the host.
  const recordUsage = (success: boolean): void => {
    try {
      recordAiNodeUsage(handle, {
        providerId: provider.id,
        externalRequestMade,
        success,
        ...(tokenUsage ? { tokenUsage } : {}),
        nowMs: now(),
      });
    } catch (error) {
      console.warn(
        'Unable to record AI node usage',
        provider.id,
        error instanceof Error ? error.name : 'storage error',
      );
    }
  };

  const failure = (
    status: AiPipelineStatus,
    latencyMs: number,
    error: string,
    rawPatch?: AiPatch,
  ): AiPipelineResult => {
    // Local failures (`provider_error`, `redaction_error`) never left the host, so they carry no
    // exchange to diagnose and are not stored. Successes never reach this branch.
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
    recordUsage(false);
    return {
      ...base,
      status,
      aiEnabled,
      externalRequestMade,
      latencyMs,
      aiSafeEvent,
      reports,
      providerId: provider.id,
      tokenUsage,
      rawPatch,
      error,
    };
  };

  try {
    const detector = options.detector ?? new RegexDetector(listEnabledRedactionRules(handle));
    const activeVault = new PlaceholderVault();
    vault = activeVault;
    const built = await buildAiSafeEvent(options.event, detector, activeVault);
    aiSafeEvent = built.aiSafeEvent;
    reports = built.reports;

    // Operator-facing history is written before the request leaves the box, so the record exists
    // even if the provider fails. Retention 0 keeps the feature off and writes nothing.
    let recorded = 0;
    try {
      recorded = recordRedactionMappings(handle, {
        eventId: options.event.eventId,
        sourceKey: options.event.sourceKey,
        safeTextByField: safeTextByField(aiSafeEvent),
        reports: built.reports,
        vault: activeVault,
        encryptKey: options.encryptKey,
        nowMs: now(),
      });
    } catch (error) {
      console.warn(
        'Unable to store redaction history',
        options.event.eventId,
        error instanceof Error ? error.name : 'storage error',
      );
    }

    const policy = options.promptPolicy ?? getAiPolicy(handle);
    externalRequestMade = true;
    let patch: AiPatch;
    try {
      patch = await (options.module ?? triageModule).run(aiSafeEvent, {
        provider,
        policy,
        fetchImpl: options.fetchImpl ?? fetch,
        now,
        onUsage: captureUsage,
        ...(capture ? { capture } : {}),
      });
    } catch (err) {
      return failure(classifyAiError(err), now() - startedAt, describeError(err));
    }

    const forDelivery = includeVerificationCode(patch, built.reports);
    const restored = restoreAiPatch(activeVault, forDelivery);
    const latencyMs = now() - startedAt;
    try {
      if (recorded > 0)
        markRedactionMappingsRestored(
          handle,
          options.event.eventId,
          restored.corrupted.length > 0 ? 'corrupted' : 'restored',
          forDelivery,
        );
    } catch (error) {
      console.warn(
        'Unable to update redaction history',
        options.event.eventId,
        error instanceof Error ? error.name : 'storage error',
      );
    }
    if (restored.corrupted.length > 0) {
      return failure(
        'corrupted_placeholder',
        latencyMs,
        `AI corrupted ${restored.corrupted.length} placeholder token(s)`,
        patch,
      );
    }

    recordUsage(true);
    return {
      ...base,
      status: 'ok',
      aiEnabled,
      externalRequestMade,
      latencyMs,
      aiSafeEvent,
      reports,
      providerId: provider.id,
      tokenUsage,
      rawPatch: patch,
      patch: restored.patch,
    };
  } catch (err) {
    return failure(
      'redaction_error',
      now() - startedAt,
      err instanceof RedactionInputTooLargeError
        ? err.message
        : `Local redaction failed: ${describeError(err)}`,
    );
  } finally {
    vault?.destroy();
  }
}
