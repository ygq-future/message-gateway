import type { RoutingRule, SourceAdapterType } from '@mg/shared/contracts';
import { INTERNAL_MAIL_SOURCE_KEY, type ChannelAliasSummary } from '@mg/shared/contracts';
import type { SelectOption, TranslateFn } from '@mg/ui';
import {
  describeChannelTarget,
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
    draft.adapterTypes.length > 0 ||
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

export interface RoutingMailboxOptionInput {
  id: string;
  name: string;
  emailAddress: string;
}

export function mailboxListIdentity(
  mail: Pick<RoutingMailboxOptionInput, 'name' | 'emailAddress'>,
) {
  const primary = mail.emailAddress.trim() || mail.name;
  const name = mail.name.trim();
  return {
    primary,
    customName: name && name.toLowerCase() !== primary.toLowerCase() ? name : null,
  };
}

export interface RoutingSourceOptionInput {
  key: string;
  name: string;
  adapter: { type: SourceAdapterType };
}

/**
 * Mailboxes use their address as the primary label; a custom name is shown additionally only
 * when it differs, and every distinct record stays selectable.
 */
export function buildRoutingSourceOptions(input: {
  mailboxes: ReadonlyArray<RoutingMailboxOptionInput>;
  sources: ReadonlyArray<RoutingSourceOptionInput>;
  unavailableMailboxIds: ReadonlyArray<string>;
  unknownSourceKeys: ReadonlyArray<string>;
  adapterTypeLabel: (type: SourceAdapterType) => string;
  unavailableMailboxLabel: (id: string) => string;
}): SelectOption<string>[] {
  const {
    mailboxes,
    sources,
    unavailableMailboxIds,
    unknownSourceKeys,
    adapterTypeLabel,
    unavailableMailboxLabel,
  } = input;
  return [
    ...mailboxes.map((mailbox) => {
      const { primary, customName } = mailboxListIdentity(mailbox);
      return {
        value: `mailbox:${mailbox.id}`,
        label: primary,
        description: customName ?? undefined,
        keywords: [mailbox.id],
      };
    }),
    ...unavailableMailboxIds.map((id) => ({
      value: `mailbox:${id}`,
      label: unavailableMailboxLabel(id),
      keywords: [id],
    })),
    ...sources.map((source) => {
      const formatLabel = adapterTypeLabel(source.adapter.type);
      return {
        value: `source:${source.key}`,
        label: source.name,
        description: `${source.key} · ${formatLabel}`,
        keywords: [source.name, source.key, formatLabel],
      };
    }),
    ...unknownSourceKeys.map((key) => ({
      value: `source:${key}`,
      label: key,
      keywords: [key],
    })),
  ];
}

export interface DestinationStatusWarning {
  label: string;
  tone: 'neutral' | 'warning' | 'danger';
}

/** Status warning shown on a destination option and when it is selected. */
export function destinationStatusWarning(
  destination: ChannelAliasSummary,
  t: TranslateFn,
): DestinationStatusWarning | null {
  if (!destination.enabled || destination.status === 'disabled') {
    return { label: t('hub.routing.destDisabledWarning'), tone: 'neutral' };
  }
  if (destination.status === 'empty') {
    return { label: t('hub.routing.destEmptyWarning'), tone: 'warning' };
  }
  if (destination.status === 'invalid') {
    return { label: t('hub.routing.destInvalidWarning'), tone: 'danger' };
  }
  return null;
}

/** Human-readable kind/details line for a destination, including real group targets. */
export function describeDestinationDetails(
  destination: ChannelAliasSummary,
  t: TranslateFn,
): string {
  const targets = destination.targets ?? [];
  const kind =
    destination.kind === 'group'
      ? t('hub.routing.destKindCollection', {
          count: destination.bindingCount ?? targets.length,
        })
      : isGroupDestination(destination)
        ? t('hub.routing.destKindGroup')
        : t('hub.routing.destKindPersonal');
  const targetText = targets.map((target) => describeChannelTarget(target, t)).join('、');
  return [kind, targetText].filter(Boolean).join(' · ');
}

/** Options for the shared searchable multi-select destination picker. */
export function buildDestinationOptions(
  destinations: ReadonlyArray<ChannelAliasSummary>,
  t: TranslateFn,
): SelectOption<string>[] {
  return destinations.map((destination) => {
    const status = destinationStatusWarning(destination, t);
    const details = describeDestinationDetails(destination, t);
    const description = status ? `${details} · ${status.label}` : details;
    return {
      value: destination.alias,
      label: destination.displayName,
      description,
      keywords: [destination.alias],
    };
  });
}

export type RoutingSourceRef =
  { kind: 'mailbox'; id: string; ref: string } | { kind: 'webhook'; key: string; ref: string };

export const ROUTING_SOURCE_REF_MAILBOX_PREFIX = 'mailbox:';
export const ROUTING_SOURCE_REF_WEBHOOK_PREFIX = 'webhook:';

/** Parses the source-page ref format: `mailbox:<id>` or `webhook:<key>`. */
export function parseRoutingSourceRef(value: string | null | undefined): RoutingSourceRef | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.startsWith(ROUTING_SOURCE_REF_MAILBOX_PREFIX)) {
    const id = trimmed.slice(ROUTING_SOURCE_REF_MAILBOX_PREFIX.length);
    return id ? { kind: 'mailbox', id, ref: `mailbox:${id}` } : null;
  }
  if (trimmed.startsWith(ROUTING_SOURCE_REF_WEBHOOK_PREFIX)) {
    const key = trimmed.slice(ROUTING_SOURCE_REF_WEBHOOK_PREFIX.length);
    return key ? { kind: 'webhook', key, ref: `webhook:${key}` } : null;
  }
  return null;
}

export type RoutingDeepLink =
  | { kind: 'rule'; ruleId: string }
  | { kind: 'source'; sourceRef: string; source: RoutingSourceRef };

/**
 * Reads `/routing?ruleId=<id>` (open an existing rule) and `/routing?sourceRef=<ref>`
 * (new rule with one preselected source). `ruleId` wins when both are present.
 */
export function parseRoutingDeepLink(search: string | null | undefined): RoutingDeepLink | null {
  const raw = search ?? '';
  const params = new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw);
  const ruleId = params.get('ruleId')?.trim();
  if (ruleId) return { kind: 'rule', ruleId };
  const source = parseRoutingSourceRef(params.get('sourceRef'));
  if (source) return { kind: 'source', sourceRef: source.ref, source };
  return null;
}

/** Removes routing deep-link params while leaving unrelated query params and hash intact. */
export function buildRoutingPageUrl(
  pathname: string,
  search: string | null | undefined,
  hash = '',
): string {
  const params = new URLSearchParams(search ?? '');
  params.delete('ruleId');
  params.delete('sourceRef');
  const query = params.toString();
  return `${pathname}${query ? `?${query}` : ''}${hash}`;
}

/**
 * Applies a source-page ref to a fresh new-rule draft so the preselected source is also the
 * clean baseline instead of an edit. Unknown refs leave the draft untouched.
 */
export function applySourceRefToDraft(
  draft: RoutingDraft,
  sourceRef: string | null | undefined,
): RoutingDraft {
  const source = parseRoutingSourceRef(sourceRef);
  if (!source) return draft;
  if (source.kind === 'mailbox') {
    return {
      ...draft,
      mailboxIds: [source.id],
      sourceKeys: '',
      sourceTypes: [],
      adapterTypes: [],
    };
  }
  return {
    ...draft,
    mailboxIds: [],
    sourceKeys: source.key,
    sourceTypes: [],
    adapterTypes: [],
  };
}
