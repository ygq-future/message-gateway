import type { CanonicalEvent } from '@mg/shared';
import type { AiPipelineStatus, RoutingPushLocale } from '@mg/shared/contracts';
import type { AiPatch } from '../ai/types';
import {
  planRuleDispatches,
  renderRulePush,
  selectRoutes,
  type RenderedRulePush,
  type StaticMatchOptions,
} from '../routing/engine';
import type { RoutingRule } from '../routing/types';

export type EvaluatedRuleDispatch =
  | {
      kind: 'skip';
      rule: RoutingRule;
      dispatchId: string;
      reason: 'ai_failure_fallback_drop' | 'ai_unavailable_paused';
    }
  | {
      kind: 'dispatch';
      rule: RoutingRule;
      dispatchId: string;
      action: 'dispatch' | 'fallback_original';
      rendered: RenderedRulePush;
      urgency: AiPatch['urgency'];
      fallbackApplied: boolean;
    };

export interface RoutingEvaluationInput {
  candidates: readonly RoutingRule[];
  event: CanonicalEvent;
  aiStatus: AiPipelineStatus;
  /** AI output used for post-AI routing filters (includes corrupted rawPatch so ignored_topic still blocks). */
  routingPatch?: AiPatch;
  /** Restored AI output used for push message rendering (omitted when AI failed or rule does not use AI). */
  renderPatch?: AiPatch;
  fastPathMatched?: boolean;
  matchOptions: StaticMatchOptions;
  hasIgnoreTerms: boolean;
  renderContext: { locale: RoutingPushLocale; sourceName?: string };
}

export interface RoutingEvaluationResult {
  suppressed: boolean;
  suppressionReason?: string;
  matchedRules: RoutingRule[];
  dispatches: EvaluatedRuleDispatch[];
}

/**
 * Pure shared routing & dispatch evaluation seam for both the production pipeline and the
 * Dry-Run simulator: selects routes after AI evaluation, plans deduplicated dispatches, renders
 * outbound content with fallback handling, and computes effective urgency.
 */
export function evaluateRoutingAndDispatches(
  input: RoutingEvaluationInput,
): RoutingEvaluationResult {
  const aiSucceeded = input.aiStatus === 'ok';
  const aiOutcome = aiSucceeded ? 'ok' : input.aiStatus === 'skipped' ? 'skipped' : 'failed';
  const { suppressed, suppressionReason, matchedRules } = selectRoutes(
    input.candidates,
    input.event,
    aiOutcome,
    input.routingPatch,
    { ...input.matchOptions, hasIgnoreTerms: input.hasIgnoreTerms },
  );

  const dispatches: EvaluatedRuleDispatch[] = [];
  for (const plan of planRuleDispatches(matchedRules, input.event, {
    aiSucceeded,
    fastPathMatched: input.fastPathMatched,
  })) {
    if (plan.kind === 'skip') {
      dispatches.push({
        kind: 'skip',
        rule: plan.rule,
        dispatchId: plan.dispatchId,
        reason: plan.reason,
      });
      continue;
    }

    const rendered = renderRulePush(plan.rule, input.event, input.renderPatch, {
      ...input.renderContext,
      ...(plan.forceOriginal ? { forceOriginal: true } : {}),
    });
    const urgency = input.fastPathMatched ? 'high' : rendered.urgency;
    dispatches.push({
      kind: 'dispatch',
      rule: plan.rule,
      dispatchId: plan.dispatchId,
      action: plan.action,
      rendered,
      urgency,
      fallbackApplied: rendered.fallbackApplied || plan.action === 'fallback_original',
    });
  }

  return {
    suppressed,
    ...(suppressionReason ? { suppressionReason } : {}),
    matchedRules,
    dispatches,
  };
}
