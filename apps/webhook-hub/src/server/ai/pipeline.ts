import type { CanonicalEvent } from '@mg/shared';
import type { WebhookHubDbHandle } from '../db';
import { buildAiSafeEvent, type AiSafeEvent } from '../redaction/ai-safe-event';
import { PlaceholderVault } from '../redaction/placeholder-vault';
import { RegexDetector, RedactionInputTooLargeError } from '../redaction/regex-detector';
import { listEnabledRedactionRules } from '../redaction/rules';
import type { FieldRedactionReport, RedactionDetector } from '../redaction/types';
import { describeError } from '../errors';
import { getAiMasterSwitch, resolveActiveAiProvider } from './providers';
import { triageModule } from './triage';
import {
  classifyAiError,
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
  'timeout',
  'http_error',
  'request_error',
  'parse_error',
  'redaction_error',
  'provider_error',
  'corrupted_placeholder',
] as const;
export type AiPipelineStatus = (typeof AI_PIPELINE_STATUSES)[number];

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
  const captureUsage = (usage: AiTokenUsage): void => {
    tokenUsage = usage;
    options.onUsage?.(usage);
  };

  const failure = (
    status: AiPipelineStatus,
    latencyMs: number,
    error: string,
  ): AiPipelineResult => ({
    ...base,
    status,
    aiEnabled,
    externalRequestMade,
    latencyMs,
    aiSafeEvent,
    reports,
    providerId: provider.id,
    tokenUsage,
    error,
  });

  try {
    const detector = options.detector ?? new RegexDetector(listEnabledRedactionRules(handle));
    const activeVault = new PlaceholderVault();
    vault = activeVault;
    const built = await buildAiSafeEvent(options.event, detector, activeVault);
    aiSafeEvent = built.aiSafeEvent;
    reports = built.reports;

    externalRequestMade = true;
    let patch: AiPatch;
    try {
      patch = await (options.module ?? triageModule).run(aiSafeEvent, {
        provider,
        fetchImpl: options.fetchImpl ?? fetch,
        now,
        onUsage: captureUsage,
      });
    } catch (err) {
      return failure(classifyAiError(err), now() - startedAt, describeError(err));
    }

    const summary = activeVault.restore(patch.summary);
    const reason = activeVault.restore(patch.reason);
    const restoredTags = patch.tags.map((tag) => activeVault.restore(tag));
    const corrupted = [
      ...summary.corrupted,
      ...reason.corrupted,
      ...restoredTags.flatMap((tag) => tag.corrupted),
    ];

    const latencyMs = now() - startedAt;
    if (corrupted.length > 0) {
      return failure(
        'corrupted_placeholder',
        latencyMs,
        `AI corrupted ${corrupted.length} placeholder token(s)`,
      );
    }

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
      patch: {
        ...patch,
        summary: summary.text,
        reason: reason.text,
        tags: restoredTags.map((tag) => tag.text),
      },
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
