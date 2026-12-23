import { createHash } from 'node:crypto';
import type { CanonicalEvent } from '@mg/shared';
import { INTERNAL_MAIL_SOURCE_KEY } from '@mg/shared/contracts';
import { knownAiCategory } from '@mg/shared/contracts';
import {
  FILTER_URGENCIES,
  SOURCE_ADAPTER_TYPES,
  type AuditFilterStatus as RoutingFilterReason,
  type SourceAdapterType,
} from '@mg/shared/contracts';
import type { AiPatch } from '../ai/types';
import { ruleUsesAi } from '../ai/readiness';
import { compileSafePattern, RedactionRuleError } from '../redaction/regex-safety';
import {
  hasAiConditions,
  type RoutingAiFailureFallback,
  type RoutingAiPolicy,
  type RoutingConditions,
  type RoutingContentPreset,
  type RoutingMode,
  type RoutingRule,
  type RoutingTextCondition,
} from './types';

export { MESSAGE_CONTENT_MAX_CHARS, renderRulePush } from './render';
export type { RenderedRulePush } from './render';

function matchesText(text: string | undefined, condition: RoutingTextCondition): boolean {
  if (text === undefined) return false;
  const haystack = condition.caseSensitive ? text : text.toLowerCase();
  const needle = condition.caseSensitive ? condition.value : condition.value.toLowerCase();
  if (condition.mode === 'contains') return haystack.includes(needle);
  if (condition.mode === 'equals') return haystack === needle;
  try {
    const { regex } = compileSafePattern(condition.value, condition.caseSensitive ? '' : 'i');
    regex.lastIndex = 0;
    return regex.test(text);
  } catch (err) {
    if (err instanceof RedactionRuleError) return false;
    throw err;
  }
}

function matchesSender(event: CanonicalEvent, condition: RoutingTextCondition): boolean {
  return (
    matchesText(event.sender.name, condition) ||
    matchesText(event.sender.address, condition) ||
    matchesText(event.sender.platformId, condition)
  );
}

export interface StaticMatchOptions {
  /**
   * True only for events that arrived through the authenticated internal service path (or a
   * replayed internal audit). Mailbox conditions must never trust external metadata.
   */
  internal?: boolean;
}

export function matchesStaticConditions(
  event: CanonicalEvent,
  conditions: RoutingConditions,
  options?: StaticMatchOptions,
): boolean {
  const { sourceKeys, mailboxIds, sourceMatch } = conditions;
  const matchesKey = sourceKeys?.includes(event.sourceKey);
  if (mailboxIds) {
    const mailboxId = event.metadata.accountId;
    const matchesMailbox =
      options?.internal === true && typeof mailboxId === 'string' && mailboxIds.includes(mailboxId);
    if (sourceMatch === 'any' && sourceKeys) {
      const matchesWebhook =
        !options?.internal && event.sourceKey !== INTERNAL_MAIL_SOURCE_KEY && matchesKey;
      if (!matchesMailbox && !matchesWebhook) return false;
    } else if (!matchesMailbox || (sourceKeys && !matchesKey)) return false;
  } else if (sourceKeys && !matchesKey) return false;
  const { sourceTypes, adapterTypes } = conditions;
  const isEmail = event.sourceType === 'email';
  const matchesAdapter = () => {
    if (!adapterTypes?.length) return true;
    const raw = event.metadata.adapterType;
    const eventAdapter: SourceAdapterType | undefined =
      typeof raw === 'string' && (SOURCE_ADAPTER_TYPES as readonly string[]).includes(raw)
        ? (raw as SourceAdapterType)
        : event.sourceType === 'sms'
          ? 'android_income_sms_gateway_webhook'
          : undefined;
    return eventAdapter !== undefined && adapterTypes.includes(eventAdapter);
  };
  if (sourceTypes?.length) {
    if (isEmail) {
      if (!sourceTypes.includes('email')) return false;
    } else {
      const matchesWebhook =
        sourceTypes.includes(event.sourceType) || sourceTypes.includes('webhook');
      if (!matchesWebhook || !matchesAdapter()) return false;
    }
  } else if (adapterTypes?.length) {
    if (isEmail || !matchesAdapter()) return false;
  }
  if (conditions.sender && !matchesSender(event, conditions.sender)) return false;
  if (conditions.title && !matchesText(event.title, conditions.title)) return false;
  if (conditions.content && !matchesText(event.content, conditions.content)) return false;
  return true;
}

/**
 * Category conditions accept canonical ids and historical aliases (`otp`, `promo`, `验证码`), so
 * rules saved before the taxonomy was normalized keep matching. An unknown legacy value never
 * collapses to `other`: it only matches a patch reporting the exact same text, otherwise every
 * unknown category would satisfy an `other` rule or be excluded by an `other` filter.
 */
function categoryMatches(entry: string, patchCategory: string): boolean {
  const expected = knownAiCategory(entry);
  if (expected !== undefined) return expected === knownAiCategory(patchCategory);
  return entry.trim().toLowerCase() === patchCategory.trim().toLowerCase();
}

/**
 * Explicit AI condition mismatches. `ai_should_notify_false` is reserved for the model judging
 * the event unworthy, so a rule requiring `shouldNotify: false` while the model says `true` is
 * reported as a generic condition mismatch instead of mislabeling the AI verdict.
 */
function aiConditionFilterReason(
  conditions: RoutingConditions,
  patch: AiPatch,
): RoutingFilterReason | undefined {
  const { aiShouldNotify, aiUrgencies, aiCategories, aiExcludedCategories } = conditions;
  if (
    aiCategories?.length &&
    !aiCategories.some((entry) => categoryMatches(entry, patch.category))
  ) {
    return 'ai_category_filtered';
  }
  if (
    aiExcludedCategories?.length &&
    aiExcludedCategories.some((entry) => categoryMatches(entry, patch.category))
  ) {
    return 'ai_category_filtered';
  }
  if (aiUrgencies && !aiUrgencies.includes(patch.urgency)) return 'ai_urgency_filtered';
  if (aiShouldNotify !== undefined && aiShouldNotify !== patch.shouldNotify) {
    return patch.shouldNotify ? 'ai_condition_filtered' : 'ai_should_notify_false';
  }
  return undefined;
}

/**
 * Per-rule AI need. Pure direct rules never call the model, except when their own conditions,
 * preset, or template consume AI output. Legacy `aiPolicy` overrides remain.
 */
export function resolveRuleAiPolicy(rule: RoutingRule): RoutingAiPolicy {
  if (!ruleUsesAi(rule)) return 'skip_fast_path';
  return rule.aiPolicy === 'force_on' ? 'force_on' : 'inherit';
}

/**
 * Picks one AI policy for the whole event: any force_on wins, otherwise all-fast-path and
 * no-candidate cases skip the external call, and inherit respects the global master switch.
 */
export function resolveRoutingAiPolicy(candidates: readonly RoutingRule[]): RoutingAiPolicy {
  if (candidates.some((rule) => resolveRuleAiPolicy(rule) === 'force_on')) return 'force_on';
  if (candidates.length === 0) return 'skip_fast_path';
  if (candidates.every((rule) => resolveRuleAiPolicy(rule) === 'skip_fast_path')) {
    return 'skip_fast_path';
  }
  return 'inherit';
}

/**
 * Why a statically matched rule did not deliver for this AI patch. Covers both the implicit
 * `ai_filter` policy and explicit AI conditions on any rule mode, so a rule that was entered and
 * filtered stays distinguishable from an event that matched no rule at all.
 */
function ruleFilterReason(rule: RoutingRule, patch: AiPatch): RoutingFilterReason | undefined {
  const { conditions } = rule;
  if (rule.mode === 'ai_filter') {
    if (!patch.shouldNotify && conditions.aiShouldNotify !== false) return 'ai_should_notify_false';
    const allowed =
      conditions.aiUrgencies ??
      (conditions.aiShouldNotify === false ? undefined : FILTER_URGENCIES);
    if (allowed && !allowed.some((value) => value === patch.urgency)) {
      return 'ai_urgency_filtered';
    }
  }
  return aiConditionFilterReason(conditions, patch);
}

export interface RoutingMatchResult {
  matchedRules: RoutingRule[];
  /** First enabled, statically matching rule that an AI condition or filter excluded. */
  filterReason?: RoutingFilterReason;
}

/**
 * Priority-ordered rule matching with stop-on-match. Rules that need AI output are evaluated only
 * against a successful patch; when AI is unavailable the caller uses the fallback matcher. An
 * `ai_filter` rule that the model judged not worth notifying is skipped without stopping the scan,
 * so a lower-priority organizing rule can still deliver the message.
 *
 * Single-pass: static conditions run first, then the unified AI filter reason. The first filter
 * reason is retained so callers can distinguish "entered a rule and was filtered" from "no rule
 * matched at all".
 */
export function matchRoutingRulesDetailed(
  rules: readonly RoutingRule[],
  event: CanonicalEvent,
  patch: AiPatch | undefined,
  options?: StaticMatchOptions,
): RoutingMatchResult {
  const matchedRules: RoutingRule[] = [];
  let filterReason: RoutingFilterReason | undefined;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (!matchesStaticConditions(event, rule.conditions, options)) continue;
    if (patch) {
      const reason = ruleFilterReason(rule, patch);
      if (reason) {
        filterReason ??= reason;
        continue;
      }
    } else if (hasAiConditions(rule.conditions)) {
      continue;
    }
    matchedRules.push(rule);
    if (rule.stopOnMatch) break;
  }
  return filterReason ? { matchedRules, filterReason } : { matchedRules };
}

export function matchRoutingRules(
  rules: readonly RoutingRule[],
  event: CanonicalEvent,
  patch: AiPatch | undefined,
  options?: StaticMatchOptions,
): RoutingRule[] {
  return matchRoutingRulesDetailed(rules, event, patch, options).matchedRules;
}

/**
 * AI failure path: static conditions already matched, AI-only conditions cannot be verified, so the
 * rule's failure fallback decides whether the original event is forwarded or dropped.
 */
export function matchRoutingRulesOnAiFailure(candidates: readonly RoutingRule[]): RoutingRule[] {
  const matched: RoutingRule[] = [];
  for (const rule of candidates) {
    matched.push(rule);
    if (rule.stopOnMatch) break;
  }
  return matched;
}

export function deterministicDispatchId(idempotencyKey: string, channelAlias: string): string {
  return createHash('sha256')
    .update(`hub-dispatch\u0000${idempotencyKey}\u0000${channelAlias}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
}

export interface RouteSelection {
  suppressionReason?: string;
  suppressed: boolean;
  matchedRules: RoutingRule[];
}

/**
 * Shared routing decision for the production pipeline and the Dry-Run preview: static candidates
 * plus the AI outcome (ok / skipped / failed) become one suppression verdict and a rule list.
 */
export function selectRoutes(
  candidates: readonly RoutingRule[],
  event: CanonicalEvent,
  aiStatus: 'ok' | 'skipped' | 'failed',
  patch: AiPatch | undefined,
  options?: StaticMatchOptions & { hasIgnoreTerms?: boolean },
): RouteSelection {
  // A validated topic flag is independent of placeholder restoration in generated text.
  if (options?.hasIgnoreTerms && patch?.ignoredTopic) {
    return { suppressed: true, suppressionReason: 'ignored_topic', matchedRules: [] };
  }
  if (aiStatus === 'failed' || (aiStatus === 'skipped' && candidates.some(ruleUsesAi))) {
    return { suppressed: false, matchedRules: matchRoutingRulesOnAiFailure(candidates) };
  }
  const analysis = aiStatus === 'ok' ? patch : undefined;
  const { matchedRules, filterReason } = matchRoutingRulesDetailed(
    candidates,
    event,
    analysis,
    options,
  );
  if (analysis && matchedRules.length === 0 && filterReason) {
    return { suppressed: true, suppressionReason: filterReason, matchedRules };
  }
  return { suppressed: false, matchedRules };
}

export type ResolvedAiUnavailableAction = 'dispatch' | 'fallback_original' | 'drop' | 'pause';

/**
 * Resolves how a matched rule behaves given the AI stage result:
 * - Non-AI rules always dispatch normally.
 * - AI-dependent rules dispatch normally only when AI succeeded (`aiSucceeded`).
 * - When AI did not succeed (`no_provider`, `skipped`, or failure), the rule's saved fallback
 *   decides: `forward_original` (the fresh-rule default) forwards the original message, `pause`
 *   stops delivery, and `drop` discards it.
 */
export function resolveRuleDeliveryAction(
  rule: RoutingRule,
  aiSucceeded: boolean,
): ResolvedAiUnavailableAction {
  if (!ruleUsesAi(rule) || aiSucceeded) return 'dispatch';
  if (rule.aiFailureFallback === 'drop') return 'drop';
  if (rule.aiFailureFallback === 'pause') return 'pause';
  return 'fallback_original';
}

export interface MatchedRuleSummary {
  id: string;
  name: string;
  priority: number;
  stopOnMatch: boolean;
  mode: RoutingMode;
  aiPolicy: RoutingAiPolicy;
  aiFailureFallback: RoutingAiFailureFallback;
  channelAlias: string;
  channelAliases?: string[];
  contentPreset: RoutingContentPreset;
}

export function describeMatchedRule(rule: RoutingRule): MatchedRuleSummary {
  return {
    id: rule.id,
    name: rule.name,
    priority: rule.priority,
    stopOnMatch: rule.stopOnMatch,
    mode: rule.mode,
    aiPolicy: rule.aiPolicy,
    aiFailureFallback: rule.aiFailureFallback,
    channelAlias: rule.targetChannelAlias,
    channelAliases: rule.targetChannelAliases,
    contentPreset: rule.contentPreset,
  };
}

export type PlannedRuleDispatch =
  | {
      kind: 'skip';
      rule: RoutingRule;
      action: 'drop' | 'pause';
      dispatchId: string;
      reason: 'ai_failure_fallback_drop' | 'ai_unavailable_paused';
    }
  | {
      kind: 'dispatch';
      rule: RoutingRule;
      action: 'dispatch' | 'fallback_original';
      dispatchId: string;
      forceOriginal: boolean;
    };

/**
 * Shared dispatch planner for both the production pipeline and Dry-Run simulator: computes
 * deterministic dispatch IDs, resolves AI failure fallback actions, and deduplicates overlapping
 * target alias sets in priority order.
 */
export function planRuleDispatches(
  matchedRules: readonly RoutingRule[],
  event: CanonicalEvent,
  options: { aiSucceeded: boolean; fastPathMatched?: boolean },
): PlannedRuleDispatch[] {
  const dispatchedAliasKeys = new Set<string>();
  const plans: PlannedRuleDispatch[] = [];
  for (const rule of matchedRules) {
    const aliasKey = [...rule.targetChannelAliases].sort().join(',');
    const dispatchId =
      rule.targetChannelAliases.length <= 1
        ? deterministicDispatchId(event.idempotencyKey, rule.targetChannelAlias)
        : deterministicDispatchId(event.idempotencyKey, `${rule.id}:${aliasKey}`);
    const action = options.fastPathMatched
      ? 'dispatch'
      : resolveRuleDeliveryAction(rule, options.aiSucceeded);
    if (action === 'drop' || action === 'pause') {
      plans.push({
        kind: 'skip',
        rule,
        action,
        dispatchId,
        reason: action === 'drop' ? 'ai_failure_fallback_drop' : 'ai_unavailable_paused',
      });
      continue;
    }
    if (dispatchedAliasKeys.has(aliasKey)) continue;
    dispatchedAliasKeys.add(aliasKey);
    plans.push({
      kind: 'dispatch',
      rule,
      action,
      dispatchId,
      forceOriginal: action === 'fallback_original' || options.fastPathMatched === true,
    });
  }
  return plans;
}
