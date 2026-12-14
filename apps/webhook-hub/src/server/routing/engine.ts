import { createHash } from 'node:crypto';
import type { CanonicalEvent } from '@mg/shared';
import { renderTemplate } from '@mg/shared';
import type { AiPatch, AiUrgency } from '../ai/types';
import { PlaceholderVault } from '../redaction/placeholder-vault';
import { compileSafePattern, RedactionRuleError } from '../redaction/regex-safety';
import type { SyncRedactionDetector } from '../redaction/types';
import {
  hasAiConditions,
  type RoutingAiPolicy,
  type RoutingConditions,
  type RoutingRule,
  type RoutingTextCondition,
} from './types';

export const MESSAGE_CONTENT_MAX_CHARS = 64 * 1024;

export interface RenderedRulePush {
  content: string;
  urgency: AiUrgency;
}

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
 * Picks one AI policy for the whole event: any force_on wins, otherwise all-fast-path and
 * no-candidate cases skip the external call, and inherit respects the global master switch.
 */
export function resolveRoutingAiPolicy(candidates: readonly RoutingRule[]): RoutingAiPolicy {
  if (candidates.some((rule) => rule.aiPolicy === 'force_on')) return 'force_on';
  if (candidates.length === 0) return 'skip_fast_path';
  if (candidates.every((rule) => rule.aiPolicy === 'skip_fast_path')) return 'skip_fast_path';
  return 'inherit';
}

/**
 * Priority-ordered rule matching with stop-on-match. Rules that need AI output are evaluated only
 * against a successful patch; when AI is unavailable the caller uses the fallback matcher.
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

function clipContent(content: string): string {
  if (content.length <= MESSAGE_CONTENT_MAX_CHARS) return content;
  return content.slice(0, MESSAGE_CONTENT_MAX_CHARS);
}

export interface RenderRulePushOptions {
  /** Push masking happens inline before dispatch, so only synchronous detectors are accepted. */
  detector: SyncRedactionDetector;
}

/**
 * Renders the rule template with locally restored AI values, then optionally masks the outbound
 * push text for shared group chats. Masking uses a throwaway vault: placeholders are intentionally
 * not restorable by the gateway.
 */
export function renderRulePush(
  rule: RoutingRule,
  event: CanonicalEvent,
  patch: AiPatch | undefined,
  options: RenderRulePushOptions,
): RenderedRulePush {
  const context = {
    event: {
      eventId: event.eventId,
      sourceType: event.sourceType,
      sourceKey: event.sourceKey,
      occurredAt: event.occurredAt,
      receivedAt: event.receivedAt,
      sender: event.sender,
      title: event.title,
      content: event.content,
      tags: event.tags,
      metadata: event.metadata,
    },
    ai: patch ?? {},
  };

  let content = renderTemplate(rule.messageTemplate, context, { missing: 'empty' }).trim();
  if (content.length === 0) content = event.content || event.title || '(empty event)';

  if (rule.maskPushContent) {
    const { detector } = options;
    const vault = new PlaceholderVault();
    try {
      content = vault.protect(content, detector.detect(content)).text;
    } finally {
      vault.destroy();
    }
  }

  return {
    content: clipContent(content),
    urgency: patch?.urgency ?? 'normal',
  };
}

export interface MatchedRuleSummary {
  id: string;
  name: string;
  priority: number;
  stopOnMatch: boolean;
  aiPolicy: RoutingAiPolicy;
  aiFailureFallback: 'forward_original' | 'drop';
  channelAlias: string;
  maskPushContent: boolean;
}

export function describeMatchedRule(rule: RoutingRule): MatchedRuleSummary {
  return {
    id: rule.id,
    name: rule.name,
    priority: rule.priority,
    stopOnMatch: rule.stopOnMatch,
    aiPolicy: rule.aiPolicy,
    aiFailureFallback: rule.aiFailureFallback,
    channelAlias: rule.targetChannelAlias,
    maskPushContent: rule.maskPushContent,
  };
}
