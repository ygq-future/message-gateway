import type { CanonicalEvent } from '@mg/shared';
import type { WebhookHubDbHandle } from '../db';
import { buildAiSafeEvent, type AiSafeEvent } from '../redaction/ai-safe-event';
import { PlaceholderVault } from '../redaction/placeholder-vault';
import { RegexDetector, RedactionInputTooLargeError } from '../redaction/regex-detector';
import { listEnabledRedactionRules } from '../redaction/rules';
import type { FieldRedactionReport } from '../redaction/types';
import { getAiMasterSwitch, resolveActiveAiProvider } from './providers';
import { triageModule } from './triage';
import { classifyAiError, type AiModule, type AiPatch, type FetchLike } from './types';

export type AiPipelinePolicy = 'inherit' | 'force_on' | 'skip_fast_path';

export type AiPipelineStatus =
  | 'ok'
  | 'skipped'
  | 'no_provider'
  | 'timeout'
  | 'http_error'
  | 'request_error'
  | 'parse_error'
  | 'redaction_error'
  | 'provider_error'
  | 'corrupted_placeholder';

export interface AiPipelineResult {
  status: AiPipelineStatus;
  policy: AiPipelinePolicy;
  aiEnabled: boolean;
  externalRequestMade: boolean;
  latencyMs: number;
  patch?: AiPatch;
  aiSafeEvent?: AiSafeEvent;
  reports?: FieldRedactionReport[];
  providerId?: string;
  error?: string;
}

export interface RunAiPipelineOptions {
  event: CanonicalEvent;
  encryptKey: string;
  policy?: AiPipelinePolicy;
  fetchImpl?: FetchLike;
  now?: () => number;
  module?: AiModule;
}

function describeError(err: unknown): string {
  if (err instanceof Error) return err.message.slice(0, 300);
  return String(err).slice(0, 300);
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
  if (!masterEnabled) {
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
    error,
  });

  try {
    const detector = new RegexDetector(listEnabledRedactionRules(handle));
    const activeVault = new PlaceholderVault();
    vault = activeVault;
    const built = buildAiSafeEvent(options.event, detector, activeVault);
    aiSafeEvent = built.aiSafeEvent;
    reports = built.reports;

    externalRequestMade = true;
    let patch: AiPatch;
    try {
      patch = await (options.module ?? triageModule).run(aiSafeEvent, {
        provider,
        fetchImpl: options.fetchImpl ?? fetch,
        now,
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
