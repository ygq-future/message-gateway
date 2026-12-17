import { INTERNAL_MAIL_SOURCE_KEY, type ChannelAliasSummary } from '@mg/shared/contracts';
import type { TranslateFn } from '@mg/ui';
import type { RoutingRule } from '../../api';
import {
  isSinglePersonalDestinationAutoSelectable,
  isGroupDestination,
  splitList,
  type RoutingDraft,
} from './model';
export interface RuleSourceGroupEntry {
  rule: RoutingRule;
  /** Position in the global priority order. */
  index: number;
}

export interface RuleSourceGroup {
  key: string;
  label: string;
  kind: 'mailbox' | 'webhook' | 'shared';
  rules: RuleSourceGroupEntry[];
}

/**
 * Groups rules by the single source they are bound to. Rules that span multiple sources or have no
 * source constraint land in one shared group. Group order and rule order both follow the global
 * priority order so the page still reads top-to-bottom as match order.
 */
export function groupRulesBySource(
  rules: ReadonlyArray<RoutingRule>,
  options: {
    mailboxes?: ReadonlyArray<{ id: string; name: string }>;
    sources?: ReadonlyArray<{ key: string; name: string }>;
    t: TranslateFn;
  },
): RuleSourceGroup[] {
  const { mailboxes = [], sources = [], t } = options;
  const groups = new Map<string, RuleSourceGroup>();
  rules.forEach((rule, index) => {
    const mailboxIds = Array.from(new Set(rule.conditions.mailboxIds ?? []));
    const sourceKeys = Array.from(new Set(rule.conditions.sourceKeys ?? [])).filter(
      (key) => key !== INTERNAL_MAIL_SOURCE_KEY,
    );
    const refs: Array<{ key: string; label: string; kind: 'mailbox' | 'webhook' }> = [
      ...mailboxIds.map((id) => ({
        key: `mailbox:${id}`,
        label: mailboxes.find((mailbox) => mailbox.id === id)?.name ?? id,
        kind: 'mailbox' as const,
      })),
      ...sourceKeys.map((key) => ({
        key: `webhook:${key}`,
        label: sources.find((source) => source.key === key)?.name ?? key,
        kind: 'webhook' as const,
      })),
    ];
    const single = refs.length === 1 ? refs[0]! : null;
    const groupKey = single ? single.key : 'shared';
    const label = single ? single.label : t('hub.routing.groups.shared');
    const kind = single ? single.kind : 'shared';
    let group = groups.get(groupKey);
    if (!group) {
      group = { key: groupKey, label, kind, rules: [] };
      groups.set(groupKey, group);
    }
    group.rules.push({ rule, index });
  });
  return Array.from(groups.values());
}

/** True when the draft narrows messages by mailbox, source key or legacy event type. */
export function draftHasSourceConstraint(draft: RoutingDraft): boolean {
  return (
    draft.mailboxIds.length > 0 ||
    draft.sourceTypes.length > 0 ||
    splitList(draft.sourceKeys).length > 0
  );
}

/**
 * A rule may only be saved with no source constraint when "all sources" was explicitly chosen.
 * Existing rules without constraints count as explicit; new rules must pick sources or all sources.
 */
export function hasExplicitSourceChoice(draft: RoutingDraft, allSourcesExplicit: boolean): boolean {
  return allSourcesExplicit || draftHasSourceConstraint(draft);
}

export interface AutoPreselectDecision {
  alias: string | null;
  /** Latches so the auto-preselection happens at most once and can be cancelled. */
  applied: boolean;
}

/**
 * Auto-preselection applies once per fresh form: only for a single usable personal
 * destination, never for group chats, and never again after the operator clears it.
 */
export function resolveAutoPreselect(input: {
  allowAutoPreselect: boolean;
  alreadyApplied: boolean;
  selectedAliases: ReadonlyArray<string>;
  destinations: ReadonlyArray<ChannelAliasSummary>;
}): AutoPreselectDecision {
  if (!input.allowAutoPreselect) return { alias: null, applied: input.alreadyApplied };
  if (input.alreadyApplied) return { alias: null, applied: true };
  if (input.selectedAliases.length > 0) return { alias: null, applied: true };
  if (input.destinations.length === 0) return { alias: null, applied: false };
  const onlyPersonal = isSinglePersonalDestinationAutoSelectable(input.destinations);
  return { alias: onlyPersonal?.alias ?? null, applied: true };
}

/** Group-target destinations (chat or collection containing a group) need a confirmation. */
export function requiresGroupConfirmation(destination: ChannelAliasSummary): boolean {
  return isGroupDestination(destination);
}

export function toggleAliasSelection(
  selectedAliases: ReadonlyArray<string>,
  alias: string,
  checked: boolean,
): string[] {
  return checked
    ? Array.from(new Set([...selectedAliases, alias]))
    : selectedAliases.filter((item) => item !== alias);
}

export function selectedDestinationNames(
  selectedAliases: ReadonlyArray<string>,
  destinations: ReadonlyArray<ChannelAliasSummary>,
): string[] {
  return selectedAliases.map(
    (alias) => destinations.find((dest) => dest.alias === alias)?.displayName ?? alias,
  );
}

export interface SearchableMultiSelectOption {
  value: string;
  label: string;
  description?: string;
  /** Extra terms included in search matching (e.g. source key or account id). */
  keywords?: string;
}
export type MultiSelectNavKey = 'ArrowDown' | 'ArrowUp' | 'Home' | 'End';

export function filterMultiSelectOptions(
  options: ReadonlyArray<SearchableMultiSelectOption>,
  query: string,
): ReadonlyArray<SearchableMultiSelectOption> {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return options;
  return options.filter((option) =>
    [option.label, option.description, option.keywords]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(normalized),
  );
}

export function moveMultiSelectIndex(
  current: number,
  count: number,
  key: MultiSelectNavKey,
): number {
  if (count <= 0) return 0;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowDown') return current < 0 ? 0 : Math.min(current + 1, count - 1);
  return current < 0 ? count - 1 : Math.max(current - 1, 0);
}

export function toggleMultiSelectValue(
  selected: ReadonlyArray<string>,
  value: string,
  checked?: boolean,
): string[] {
  const has = selected.includes(value);
  const next = checked ?? !has;
  if (next) return has ? [...selected] : [...selected, value];
  return selected.filter((entry) => entry !== value);
}
