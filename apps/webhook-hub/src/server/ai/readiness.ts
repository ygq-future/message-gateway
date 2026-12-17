import type { WebhookHubDbHandle } from '../db';
import { listRoutingRules } from '../routing/store';
import {
  hasAiConditions,
  type RoutingConditions,
  type RoutingMode,
  type RoutingRule,
  type RoutingRulePatch,
} from '../routing/types';
import { getAiMasterSwitch, listAiProviders } from './providers';

export type AiReadinessReason =
  | 'ready'
  | 'master_off'
  | 'no_providers'
  | 'no_enabled_providers'
  | 'untested_providers'
  | 'all_tests_failed';

export interface AiAffectedRuleSummary {
  id: string;
  name: string;
  enabled: boolean;
  mode: RoutingMode;
}

export interface AiReadinessState {
  ready: boolean;
  canEnableMaster: boolean;
  masterEnabled: boolean;
  reason: AiReadinessReason;
  totalProviderCount: number;
  enabledProviderCount: number;
  qualifiedProviderCount: number;
  qualifiedProviderIds: string[];
  untestedEnabledCount: number;
  staleEnabledCount: number;
  failedEnabledCount: number;
  affectedRuleCount: number;
  affectedRules: AiAffectedRuleSummary[];
}

const AI_TEMPLATE_VAR_RE = /\{\{\s*ai\./;

/** True when evaluating or rendering this rule depends on AI output or invokes the AI pipeline. */
export function ruleUsesAi(
  rule: Pick<RoutingRule, 'mode' | 'aiPolicy' | 'conditions' | 'contentPreset' | 'messageTemplate'>,
): boolean {
  if (rule.mode !== 'direct') return true;
  if (rule.aiPolicy === 'force_on') return true;
  if (hasAiConditions(rule.conditions)) return true;
  if (rule.contentPreset === 'smart' || rule.contentPreset === 'summary_original') return true;
  if (rule.contentPreset === 'custom' && AI_TEMPLATE_VAR_RE.test(rule.messageTemplate)) return true;
  return false;
}

export function getAiReadiness(handle: WebhookHubDbHandle): AiReadinessState {
  const providers = listAiProviders(handle);
  const masterEnabled = getAiMasterSwitch(handle);
  const enabledProviders = providers.filter((provider) => provider.enabled);
  const qualifiedProviderIds = enabledProviders
    .filter((provider) => provider.qualified)
    .map((provider) => provider.id);
  const untestedEnabledCount = enabledProviders.filter(
    (provider) => provider.testState === 'untested',
  ).length;
  const staleEnabledCount = enabledProviders.filter(
    (provider) => provider.testState === 'stale',
  ).length;
  const failedEnabledCount = enabledProviders.filter(
    (provider) => provider.testState === 'failed',
  ).length;

  const canEnableMaster = qualifiedProviderIds.length > 0;
  const ready = masterEnabled && canEnableMaster;

  let reason: AiReadinessReason;
  if (ready) {
    reason = 'ready';
  } else if (canEnableMaster && !masterEnabled) {
    reason = 'master_off';
  } else if (providers.length === 0) {
    reason = 'no_providers';
  } else if (enabledProviders.length === 0) {
    reason = 'no_enabled_providers';
  } else if (untestedEnabledCount > 0 || staleEnabledCount > 0) {
    reason = 'untested_providers';
  } else {
    reason = 'all_tests_failed';
  }

  const affectedRules: AiAffectedRuleSummary[] = listRoutingRules(handle)
    .filter((rule) => ruleUsesAi(rule))
    .map((rule) => ({
      id: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      mode: rule.mode,
    }));

  return {
    ready,
    canEnableMaster,
    masterEnabled,
    reason,
    totalProviderCount: providers.length,
    enabledProviderCount: enabledProviders.length,
    qualifiedProviderCount: qualifiedProviderIds.length,
    qualifiedProviderIds,
    untestedEnabledCount,
    staleEnabledCount,
    failedEnabledCount,
    affectedRuleCount: affectedRules.length,
    affectedRules,
  };
}

function normalizedAiConditions(conditions: RoutingConditions) {
  return {
    aiCategories: conditions.aiCategories ?? [],
    aiExcludedCategories: conditions.aiExcludedCategories ?? [],
    aiUrgencies: conditions.aiUrgencies ?? [],
    aiShouldNotify: conditions.aiShouldNotify ?? null,
  };
}

function aiConfigChanged(existing: RoutingRule, next: RoutingRule): boolean {
  if (existing.mode !== next.mode) return true;
  if (existing.aiPolicy !== next.aiPolicy) return true;
  if (existing.contentPreset !== next.contentPreset) return true;
  if (existing.messageTemplate !== next.messageTemplate) return true;
  if (existing.aiFailureFallback !== next.aiFailureFallback) return true;
  return (
    JSON.stringify(normalizedAiConditions(existing.conditions)) !==
    JSON.stringify(normalizedAiConditions(next.conditions))
  );
}

export type RuleAiValidationResult =
  { ok: true } | { ok: false; code: 'ai_not_ready'; error: string; readiness: AiReadinessState };

export function aiNotReadyErrorMessage(readiness: AiReadinessState): string {
  switch (readiness.reason) {
    case 'master_off':
      return 'AI master switch is off. Turn on the AI master switch before enabling or configuring AI features.';
    case 'no_providers':
      return 'No AI provider is configured. Add, enable, and pass a connectivity test on an AI node first.';
    case 'no_enabled_providers':
      return 'No AI provider is enabled. Enable and pass a connectivity test on at least one AI node first.';
    case 'untested_providers':
      return 'Enabled AI nodes have untested or modified configurations. Run and pass a connectivity test first.';
    case 'all_tests_failed':
      return 'All enabled AI nodes failed their latest connectivity test. Fix configuration and re-test first.';
    case 'ready':
      return '';
  }
}

/**
 * Server-side gate enforced on every rule create/update:
 * - Creating an AI-dependent rule requires ready AI.
 * - Updating an existing AI rule when AI is unready allows disabling, converting to direct, or
 *   updating non-AI fields (source/target/name/priority/stopOnMatch) while keeping AI fields locked.
 */
export function validateRuleAiChange(
  existing: RoutingRule | null,
  next: Pick<
    RoutingRule,
    | 'enabled'
    | 'mode'
    | 'aiPolicy'
    | 'conditions'
    | 'contentPreset'
    | 'messageTemplate'
    | 'aiFailureFallback'
  >,
  patch: RoutingRulePatch | null,
  readiness: AiReadinessState,
): RuleAiValidationResult {
  if (readiness.ready) return { ok: true };

  const usesAi = ruleUsesAi(next);
  if (!usesAi) return { ok: true };

  if (!existing) {
    return {
      ok: false,
      code: 'ai_not_ready',
      error: aiNotReadyErrorMessage(readiness),
      readiness,
    };
  }

  if (!existing.enabled && next.enabled) {
    return {
      ok: false,
      code: 'ai_not_ready',
      error: aiNotReadyErrorMessage(readiness),
      readiness,
    };
  }

  if (
    patch?.aiFailureFallback !== undefined &&
    patch.aiFailureFallback !== existing.aiFailureFallback
  ) {
    return {
      ok: false,
      code: 'ai_not_ready',
      error: aiNotReadyErrorMessage(readiness),
      readiness,
    };
  }

  const nextAsRule: RoutingRule = {
    ...existing,
    ...next,
  };
  if (aiConfigChanged(existing, nextAsRule)) {
    return {
      ok: false,
      code: 'ai_not_ready',
      error: aiNotReadyErrorMessage(readiness),
      readiness,
    };
  }

  return { ok: true };
}
