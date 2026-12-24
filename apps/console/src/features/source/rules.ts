import type { RoutingRule, SourceAdapterType } from '@mg/shared/contracts';
import { createContext } from 'react';
import { INTERNAL_MAIL_SOURCE_KEY } from '@mg/shared/contracts';
import { parseRoutingSourceRef, type RoutingSourceRef } from '../routing/selection';

export const SourceRuleContext = createContext<{
  rules: readonly RoutingRule[];
  destinations: ReadonlyMap<string, string>;
  adapterTypes: ReadonlyMap<string, SourceAdapterType>;
  busy: boolean;
  save: (rule: RoutingRule, conditions: RoutingRule['conditions']) => void;
} | null>(null);

export type SourceRuleLinkContext = ReadonlyMap<string, SourceAdapterType>;

export interface LinkedSourceRule {
  rule: RoutingRule;
  disabled: boolean;
  shared: boolean;
  allSources: boolean;
}

export function makeSourceRef(kind: RoutingSourceRef['kind'], idOrKey: string): string {
  return `${kind}:${idOrKey}`;
}

function acceptsType(
  rule: RoutingRule,
  source: RoutingSourceRef,
  adapterType: SourceAdapterType | undefined,
) {
  const { sourceTypes, adapterTypes } = rule.conditions;
  if (source.kind === 'mailbox') {
    return !sourceTypes?.length || sourceTypes.includes('email');
  }
  const eventType = adapterType === 'android_income_sms_gateway_webhook' ? 'sms' : 'webhook';
  if (sourceTypes?.length) {
    const typeOk = sourceTypes.includes(eventType) || sourceTypes.includes('webhook');
    if (!typeOk) return false;
  }
  if (adapterTypes?.length) {
    return adapterType !== undefined && adapterTypes.includes(adapterType);
  }
  return true;
}

function includesSource(rule: RoutingRule, source: RoutingSourceRef) {
  const { mailboxIds, sourceKeys, sourceMatch } = rule.conditions;
  if (!mailboxIds?.length && !sourceKeys?.length) return true;
  if (source.kind === 'webhook') {
    return (!mailboxIds?.length || sourceMatch === 'any') && !!sourceKeys?.includes(source.key);
  }
  const internal = sourceKeys?.includes(INTERNAL_MAIL_SOURCE_KEY);
  if (!mailboxIds?.length) return !!internal;
  return (
    (!sourceKeys?.length || sourceMatch === 'any' || internal) && mailboxIds.includes(source.id)
  );
}

function sourceCount({ mailboxIds, sourceKeys }: RoutingRule['conditions']) {
  const mailCount = mailboxIds?.length ?? 0;
  const keys = sourceKeys?.length ?? 0;
  return mailCount + keys - (mailCount && sourceKeys?.includes(INTERNAL_MAIL_SOURCE_KEY) ? 1 : 0);
}

export function linkedRulesForSource(
  rules: readonly RoutingRule[],
  sourceRef: string,
  context: SourceRuleLinkContext,
): LinkedSourceRule[] {
  const source = parseRoutingSourceRef(sourceRef);
  if (!source) return [];
  const adapterType = source.kind === 'webhook' ? context.get(source.key) : undefined;
  return rules
    .filter((rule) => acceptsType(rule, source, adapterType) && includesSource(rule, source))
    .map((rule) => {
      const { mailboxIds, sourceKeys, sourceTypes, adapterTypes } = rule.conditions;
      return {
        rule,
        disabled: !rule.enabled,
        shared:
          sourceCount(rule.conditions) !== 1 ||
          (!mailboxIds?.length && !!sourceKeys?.includes(INTERNAL_MAIL_SOURCE_KEY)),
        allSources:
          !mailboxIds?.length &&
          !sourceKeys?.length &&
          !sourceTypes?.length &&
          !adapterTypes?.length,
      };
    });
}
/** Removing the last explicit source would broaden the rule to every source. */
export function canToggleRuleSource(
  rule: RoutingRule,
  source: RoutingSourceRef,
  adapterType: SourceAdapterType | undefined,
) {
  if (!acceptsType(rule, source, adapterType)) return false;
  const { mailboxIds, sourceKeys, sourceMatch } = rule.conditions;
  // Editing a conjunctive legacy filter here would activate unrelated source keys.
  if (
    mailboxIds?.length &&
    sourceMatch !== 'any' &&
    sourceKeys?.some((key) => key !== INTERNAL_MAIL_SOURCE_KEY)
  )
    return false;
  if (
    source.kind === 'mailbox' &&
    !mailboxIds?.length &&
    sourceKeys?.includes(INTERNAL_MAIL_SOURCE_KEY)
  )
    return false;
  const count = sourceCount(rule.conditions);
  return count > 1 || (count === 1 && !includesSource(rule, source));
}
export function toggleRuleSource(
  rule: RoutingRule,
  source: RoutingSourceRef,
  adapterType: SourceAdapterType | undefined,
) {
  if (!canToggleRuleSource(rule, source, adapterType)) return null;
  const conditions = { ...rule.conditions };
  const field = source.kind === 'mailbox' ? 'mailboxIds' : 'sourceKeys';
  const id = source.kind === 'mailbox' ? source.id : source.key;
  const ids = conditions[field] ?? [];
  const next = ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id];
  if (next.length) conditions[field] = next;
  else delete conditions[field];
  if (
    rule.conditions.mailboxIds?.length &&
    conditions.sourceKeys?.includes(INTERNAL_MAIL_SOURCE_KEY)
  ) {
    conditions.sourceKeys = conditions.sourceKeys.filter((key) => key !== INTERNAL_MAIL_SOURCE_KEY);
    if (!conditions.sourceKeys.length) delete conditions.sourceKeys;
  }
  if (conditions.mailboxIds && conditions.sourceKeys) conditions.sourceMatch = 'any';
  else delete conditions.sourceMatch;
  return conditions;
}

/** Keeps in-memory routing rules aligned with a renamed webhook source key before the refresh completes. */
export function remapRulesForRenamedSource(
  rules: readonly RoutingRule[],
  previousKey: string,
  nextKey: string,
): RoutingRule[] {
  if (!previousKey || previousKey === nextKey) return [...rules];
  return rules.map((rule) => {
    const keys = rule.conditions.sourceKeys;
    if (!keys?.includes(previousKey)) return rule;
    return {
      ...rule,
      conditions: {
        ...rule.conditions,
        sourceKeys: Array.from(
          new Set(keys.map((item) => (item === previousKey ? nextKey : item))),
        ),
      },
    };
  });
}
