import { createHash } from 'node:crypto';
import type { CanonicalEvent } from '@mg/shared';
import type { AiPatch } from '../ai/types';
import { compileSafePattern, RedactionRuleError } from '../redaction/regex-safety';
import {
  hasAiConditions,
  type RoutingAiPolicy,
  type RoutingConditions,
  type RoutingContentPreset,
  type RoutingMode,
  type RoutingRule,
  type RoutingTextCondition,
} from './types';

export { MESSAGE_CONTENT_MAX_CHARS, renderRulePush } from './render';
export type { RenderedRulePush, RenderRulePushOptions } from './render';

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
  if (conditions.sourceKeys && !conditions.sourceKeys.includes(event.sourceKey)) return false;
  if (conditions.mailboxIds) {
    if (options?.internal !== true) return false;
    const mailboxId = event.metadata.accountId;
    if (typeof mailboxId !== 'string' || !conditions.mailboxIds.includes(mailboxId)) return false;
  }
  if (conditions.sourceTypes && !conditions.sourceTypes.includes(event.sourceType)) {
    return false;
  }
  if (conditions.sender && !matchesSender(event, conditions.sender)) return false;
  if (conditions.title && !matchesText(event.title, conditions.title)) return false;
  if (conditions.content && !matchesText(event.content, conditions.content)) return false;
  return true;
}

export function matchesAiConditions(conditions: RoutingConditions, patch: AiPatch): boolean {
  if (conditions.aiCategories) {
    const category = patch.category.toLowerCase();
    if (!conditions.aiCategories.some((entry) => entry.toLowerCase() === category)) return false;
  }
  if (conditions.aiUrgencies && !conditions.aiUrgencies.includes(patch.urgency)) return false;
  if (conditions.aiShouldNotify !== undefined && conditions.aiShouldNotify !== patch.shouldNotify) {
    return false;
  }
  return true;
}

/**
 * Per-rule AI need. `direct` rules never call the model, except when their own conditions are
 * AI-derived (they cannot be evaluated without a patch). Legacy `aiPolicy` overrides remain.
 */
export function resolveRuleAiPolicy(rule: RoutingRule): RoutingAiPolicy {
  if (rule.mode === 'direct') {
    return hasAiConditions(rule.conditions) ? 'inherit' : 'skip_fast_path';
  }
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
 * True when the model's negative verdict removes this rule. A rule that explicitly conditions on
 * `aiShouldNotify: false` asked for exactly that verdict, so it stays.
 */
function declinesNotification(rule: RoutingRule, patch: AiPatch | undefined): boolean {
  return (
    rule.mode === 'ai_filter' &&
    patch?.shouldNotify === false &&
    rule.conditions.aiShouldNotify !== false
  );
}

/**
 * AI may only silence a message when every matching rule delegated that decision to it
 * (`ai_filter`). A single `ai_organize`/`direct` rule keeps the message flowing: organizing must
 * never lose mail.
 */
export function isAiSuppression(
  candidates: readonly RoutingRule[],
  patch: AiPatch | undefined,
): boolean {
  return (
    patch?.shouldNotify === false &&
    candidates.length > 0 &&
    candidates.every((rule) => declinesNotification(rule, patch))
  );
}

/**
 * Priority-ordered rule matching with stop-on-match. Rules that need AI output are evaluated only
 * against a successful patch; when AI is unavailable the caller uses the fallback matcher. An
 * `ai_filter` rule that the model judged not worth notifying is skipped without stopping the scan,
 * so a lower-priority organizing rule can still deliver the message.
 */
export function matchRoutingRules(
  rules: readonly RoutingRule[],
  event: CanonicalEvent,
  patch: AiPatch | undefined,
  options?: StaticMatchOptions,
): RoutingRule[] {
  const matched: RoutingRule[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (declinesNotification(rule, patch)) continue;
    if (!matchesStaticConditions(event, rule.conditions, options)) continue;
    if (hasAiConditions(rule.conditions)) {
      if (!patch) continue;
      if (!matchesAiConditions(rule.conditions, patch)) continue;
    }
    matched.push(rule);
    if (rule.stopOnMatch) break;
  }
  return matched;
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
  /** True only when the model's `shouldNotify: false` is allowed to silence the event. */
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
  options?: StaticMatchOptions,
): RouteSelection {
  if (isAiSuppression(candidates, patch)) return { suppressed: true, matchedRules: [] };
  if (aiStatus === 'failed') {
    return { suppressed: false, matchedRules: matchRoutingRulesOnAiFailure(candidates) };
  }
  return {
    suppressed: false,
    matchedRules: matchRoutingRules(
      candidates,
      event,
      aiStatus === 'ok' ? patch : undefined,
      options,
    ),
  };
}

export interface MatchedRuleSummary {
  id: string;
  name: string;
  priority: number;
  stopOnMatch: boolean;
  mode: RoutingMode;
  aiPolicy: RoutingAiPolicy;
  aiFailureFallback: 'forward_original' | 'drop';
  channelAlias: string;
  contentPreset: RoutingContentPreset;
  maskPushContent: boolean;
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
    contentPreset: rule.contentPreset,
    maskPushContent: rule.maskPushContent,
  };
}
