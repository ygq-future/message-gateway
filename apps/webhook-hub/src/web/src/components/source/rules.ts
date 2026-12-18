import { createContext } from 'react';
import { INTERNAL_MAIL_SOURCE_KEY } from '@mg/shared/contracts';
export const SourceRuleContext = createContext<{
  rules: readonly RoutingRule[];
  destinations: ReadonlyMap<string, string>;
  sourceTypes: ReadonlyMap<string, string>;
  busy: boolean;
  save: (rule: RoutingRule, conditions: RoutingRule['conditions']) => void;
} | null>(null);
import type { RoutingRule } from '../../api';
import { parseRoutingSourceRef, type RoutingSourceRef } from '../routing/selection';

export type SourceRuleLinkContext = ReadonlyMap<string, string>;

export interface LinkedSourceRule {
  rule: RoutingRule;
  disabled: boolean;
  shared: boolean;
  allSources: boolean;
}

export function makeSourceRef(kind: RoutingSourceRef['kind'], idOrKey: string): string {
  return `${kind}:${idOrKey}`;
}

/** Source keys, mailbox ids and source types are conjunctive in the routing engine. */
function compatible(rule: RoutingRule, source: RoutingSourceRef, type: string | undefined) {
  const { mailboxIds, sourceKeys, sourceTypes } = rule.conditions;
  if (source.kind === 'mailbox')
    return (
      (!sourceKeys?.length || sourceKeys.includes(INTERNAL_MAIL_SOURCE_KEY)) &&
      (!sourceTypes?.length || sourceTypes.includes('email'))
    );
  return !mailboxIds?.length && (!sourceTypes?.length || sourceTypes.some((t) => t === type));
}
function sourceList(rule: RoutingRule, source: RoutingSourceRef) {
  return source.kind === 'mailbox' ? rule.conditions.mailboxIds : rule.conditions.sourceKeys;
}
function sourceId(source: RoutingSourceRef) {
  return source.kind === 'mailbox' ? source.id : source.key;
}
export function linkedRulesForSource(
  rules: readonly RoutingRule[],
  sourceRef: string,
  context: SourceRuleLinkContext,
): LinkedSourceRule[] {
  const source = parseRoutingSourceRef(sourceRef);
  if (!source) return [];
  const type = source.kind === 'webhook' ? context.get(source.key) : undefined;
  return rules
    .filter((rule) => {
      const ids = sourceList(rule, source);
      return compatible(rule, source, type) && (!ids?.length || ids.includes(sourceId(source)));
    })
    .map((rule) => {
      const { mailboxIds, sourceKeys, sourceTypes } = rule.conditions;
      const ids = sourceList(rule, source);
      return {
        rule,
        disabled: !rule.enabled,
        shared: !ids?.length || ids.length > 1,
        allSources: !mailboxIds?.length && !sourceKeys?.length && !sourceTypes?.length,
      };
    });
}
/** Removing the last explicit source would broaden the rule to every source. */
export function canToggleRuleSource(
  rule: RoutingRule,
  source: RoutingSourceRef,
  type: string | undefined,
) {
  const ids = sourceList(rule, source);
  return (
    !!ids?.length &&
    compatible(rule, source, type) &&
    (ids.length > 1 || ids[0] !== sourceId(source))
  );
}
export function toggleRuleSource(
  rule: RoutingRule,
  source: RoutingSourceRef,
  type: string | undefined,
) {
  const ids = sourceList(rule, source);
  if (!ids || !canToggleRuleSource(rule, source, type)) return null;
  const key = sourceId(source);
  const next = ids.includes(key) ? ids.filter((id) => id !== key) : [...ids, key];
  if (!next.length) return null;
  return { ...rule.conditions, [source.kind === 'mailbox' ? 'mailboxIds' : 'sourceKeys']: next };
}
