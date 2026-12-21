import type { TranslateFn } from '@mg/ui';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { DEFAULT_MESSAGE_TEMPLATE, ROUTING_RULE_DEFAULTS } from '../../../../defaults';
import type {
  AiFailureFallback,
  AiPipelinePolicy,
  AiUrgency,
  RoutingConditions,
  RoutingContentPreset,
  RoutingMode,
  RoutingRule,
  RoutingRuleInput,
  RoutingRulePushLocale,
  SourceType,
  TextCondition,
} from '../../api';
import { ROUTING_PRESET_KEYS, defaultNotificationMode, describeConditions } from './model';

export interface RoutingDraft {
  name: string;
  enabled: boolean;
  priority: string;
  stopOnMatch: boolean;
  mode: RoutingMode;
  contentPreset: RoutingContentPreset;
  pushLocale: RoutingRulePushLocale;
  channel: string;
  channels: string[];
  version?: number;
  aiPolicy: AiPipelinePolicy;
  fallback: AiFailureFallback;
  sourceMatch?: 'any';
  sourceKeys: string;
  sourceTypes: SourceType[];
  mailboxIds: string[];
  sender: TextConditionDraft;
  title: TextConditionDraft;
  content: TextConditionDraft;
  aiCategories: string[];
  aiExcludedCategories: string[];
  aiUrgencies: AiUrgency[];
  notify: 'any' | 'yes' | 'no';
  template: string;
}

export interface TextConditionDraft {
  enabled: boolean;
  mode: TextCondition['mode'];
  value: string;
  caseSensitive: boolean;
}

export const EMPTY_TEXT_CONDITION: TextConditionDraft = {
  enabled: false,
  mode: 'contains',
  value: '',
  caseSensitive: false,
};

export function textDraft(condition: TextCondition | undefined): TextConditionDraft {
  return condition
    ? {
        enabled: true,
        mode: condition.mode,
        value: condition.value,
        caseSensitive: condition.caseSensitive,
      }
    : { ...EMPTY_TEXT_CONDITION };
}

export function toRoutingDraft(rule: RoutingRule | null, aiReady = false): RoutingDraft {
  const conditions = rule?.conditions ?? {};
  const defaultMode = rule?.mode ?? defaultNotificationMode(aiReady);
  const channels =
    rule?.targetChannelAliases && rule.targetChannelAliases.length > 0
      ? [...rule.targetChannelAliases]
      : rule?.targetChannelAlias
        ? [rule.targetChannelAlias]
        : [];
  return {
    name: rule?.name ?? '',
    enabled: rule?.enabled ?? true,
    priority: String(rule?.priority ?? ROUTING_RULE_DEFAULTS.priority),
    stopOnMatch: rule?.stopOnMatch ?? ROUTING_RULE_DEFAULTS.stopOnMatch,
    mode: defaultMode,
    contentPreset:
      rule?.contentPreset ??
      (defaultMode === 'direct'
        ? ROUTING_RULE_DEFAULTS.directContentPreset
        : ROUTING_RULE_DEFAULTS.contentPreset),
    pushLocale: rule?.pushLocale ?? ROUTING_RULE_DEFAULTS.pushLocale,
    channel: channels[0] ?? '',
    channels,
    ...(rule?.version !== undefined ? { version: rule.version } : {}),
    aiPolicy: rule?.aiPolicy ?? ROUTING_RULE_DEFAULTS.aiPolicy,
    fallback: rule?.aiFailureFallback ?? ROUTING_RULE_DEFAULTS.aiFailureFallback,
    ...(conditions.sourceMatch ? { sourceMatch: conditions.sourceMatch } : {}),
    sourceKeys: conditions.sourceKeys?.join(', ') ?? '',
    sourceTypes: conditions.sourceTypes ?? [],
    mailboxIds: conditions.mailboxIds ?? [],
    sender: textDraft(conditions.sender),
    title: textDraft(conditions.title),
    content: textDraft(conditions.content),
    aiCategories: [...(conditions.aiCategories ?? [])],
    aiExcludedCategories: [...(conditions.aiExcludedCategories ?? [])],
    aiUrgencies: conditions.aiUrgencies ?? [],
    notify:
      conditions.aiShouldNotify === undefined ? 'any' : conditions.aiShouldNotify ? 'yes' : 'no',
    template: rule?.messageTemplate ?? DEFAULT_MESSAGE_TEMPLATE,
  };
}

export function splitList(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function textCondition(draft: TextConditionDraft): TextCondition | undefined {
  if (!draft.enabled || !draft.value.trim()) return undefined;
  return { mode: draft.mode, value: draft.value.trim(), caseSensitive: draft.caseSensitive };
}

export function buildConditions(draft: RoutingDraft): RoutingConditions {
  const sourceKeys = splitList(draft.sourceKeys);
  const aiCategories = draft.aiCategories.filter((entry) => entry.trim().length > 0);
  const aiExcludedCategories = draft.aiExcludedCategories.filter(
    (entry) => entry.trim().length > 0,
  );
  const sender = textCondition(draft.sender);
  const title = textCondition(draft.title);
  const content = textCondition(draft.content);
  return {
    ...(draft.sourceMatch && sourceKeys.length && draft.mailboxIds.length
      ? { sourceMatch: draft.sourceMatch }
      : {}),
    ...(sourceKeys.length > 0 ? { sourceKeys } : {}),
    ...(draft.sourceTypes.length > 0 ? { sourceTypes: draft.sourceTypes } : {}),
    ...(draft.mailboxIds.length > 0 ? { mailboxIds: draft.mailboxIds } : {}),
    ...(sender ? { sender } : {}),
    ...(title ? { title } : {}),
    ...(content ? { content } : {}),
    ...(aiCategories.length > 0 ? { aiCategories } : {}),
    ...(draft.mode !== 'direct' && aiExcludedCategories.length > 0 ? { aiExcludedCategories } : {}),
    ...(draft.aiUrgencies.length > 0 ? { aiUrgencies: draft.aiUrgencies } : {}),
    ...(draft.notify === 'any' ? {} : { aiShouldNotify: draft.notify === 'yes' }),
  };
}

export function resolveDraftChannels(draft: RoutingDraft): string[] {
  const list = draft.channels.map((c) => c.trim()).filter(Boolean);
  if (list.length > 0) return Array.from(new Set(list));
  const single = draft.channel.trim();
  return single ? [single] : [];
}

/**
 * Keeps the legacy `aiPolicy` override coherent with the chosen mode: direct forwarding always
 * skips AI, and a non-direct rule may not carry the "skip AI" override that would contradict it.
 * An explicit `force_on` override is preserved.
 */
export function syncAiPolicy(mode: RoutingMode, aiPolicy: AiPipelinePolicy): AiPipelinePolicy {
  if (mode === 'direct') return 'skip_fast_path';
  return aiPolicy === 'skip_fast_path' ? 'inherit' : aiPolicy;
}

/**
 * Builds the save payload from the draft. `mode` is authoritative: it also derives the legacy
 * `aiPolicy` field so older engine paths keep behaving as the user chose.
 */
export function buildRoutingPayload(draft: RoutingDraft): RoutingRuleInput {
  const priority = Number(draft.priority);
  const aliases = resolveDraftChannels(draft);
  const trimmedName = draft.name.trim();
  return {
    ...(trimmedName ? { name: trimmedName } : {}),
    enabled: draft.enabled,
    priority,
    stopOnMatch: draft.stopOnMatch,
    conditions: buildConditions(draft),
    mode: draft.mode,
    contentPreset: draft.contentPreset,
    pushLocale: draft.pushLocale,
    aiPolicy: syncAiPolicy(draft.mode, draft.aiPolicy),
    aiFailureFallback: draft.fallback,
    targetChannelAlias: aliases[0] ?? '',
    targetChannelAliases: aliases,
    messageTemplate: draft.template,
    ...(draft.version !== undefined ? { expectedVersion: draft.version } : {}),
  };
}

export type RoutingDraftErrorKey = 'name' | 'channel' | 'priority' | 'template';

/** Validates the draft and returns the offending field so the drawer can focus it. */
export function validateRoutingDraft(draft: RoutingDraft): RoutingDraftErrorKey | null {
  if (resolveDraftChannels(draft).length === 0) return 'channel';
  const priority = Number(draft.priority);
  if (!Number.isInteger(priority) || priority < 0 || priority > 10_000) return 'priority';
  if (draft.contentPreset === 'custom' && !draft.template.trim()) return 'template';
  return null;
}

const AI_TEMPLATE_RE = /\{\{\s*ai\./;

export function ruleDraftUsesAi(draft: RoutingDraft): boolean {
  if (draft.mode !== 'direct') return true;
  if (draft.aiPolicy === 'force_on') return true;
  if (draft.contentPreset === 'smart' || draft.contentPreset === 'summary_original') return true;
  if (draft.contentPreset === 'custom' && AI_TEMPLATE_RE.test(draft.template)) return true;
  return (
    draft.aiCategories.length > 0 ||
    draft.aiExcludedCategories.length > 0 ||
    draft.aiUrgencies.length > 0 ||
    draft.notify !== 'any'
  );
}

export function summarizeDraftEffect(
  draft: RoutingDraft,
  channels: ReadonlyArray<Pick<ChannelAliasSummary, 'alias' | 'displayName'>>,
  mailboxes: ReadonlyArray<{ id: string; name: string }>,
  sources: ReadonlyArray<{ key: string; name: string }>,
  t: TranslateFn,
): string {
  const conditions = buildConditions(draft);
  if (conditions.sourceKeys) {
    conditions.sourceKeys = conditions.sourceKeys.map(
      (key) => sources.find((source) => source.key === key)?.name ?? key,
    );
  }
  const parts = describeConditions(conditions, { t, mailboxes });
  const sourceDesc =
    parts.length > 0
      ? parts.join(t('hub.routing.summary.separator'))
      : t('hub.routing.summary.allMessages');
  const aliases = resolveDraftChannels(draft);
  const targetDesc =
    aliases.length > 0
      ? aliases
          .map((alias) => channels.find((c) => c.alias === alias)?.displayName ?? alias)
          .join(', ')
      : t('common.form.selectPlaceholder');
  const modeDesc =
    draft.mode === 'direct'
      ? t('hub.routing.modeOption.direct')
      : draft.mode === 'ai_organize'
        ? t('hub.routing.modeOption.ai_organize')
        : t('hub.routing.modeOption.ai_filter');
  return `${sourceDesc} · ${modeDesc} → ${targetDesc}`;
}

export function summarizeAdvancedSettings(draft: RoutingDraft, t: TranslateFn): string {
  const items: string[] = [];
  const defaultPreset =
    draft.mode === 'direct'
      ? ROUTING_RULE_DEFAULTS.directContentPreset
      : ROUTING_RULE_DEFAULTS.contentPreset;
  if (draft.contentPreset !== defaultPreset) {
    items.push(t(ROUTING_PRESET_KEYS[draft.contentPreset]));
  }
  const priorityNum = Number(draft.priority);
  if (priorityNum !== ROUTING_RULE_DEFAULTS.priority) {
    items.push(`${t('hub.routing.field.priorityShort')} ${priorityNum}`);
  }
  if (!draft.stopOnMatch) {
    items.push(t('hub.routing.summary.continueMatching'));
  }
  if (draft.fallback !== ROUTING_RULE_DEFAULTS.aiFailureFallback) {
    items.push(
      t(
        draft.fallback === 'pause'
          ? 'hub.routing.fallback.pause'
          : draft.fallback === 'drop'
            ? 'hub.routing.fallback.drop'
            : 'hub.routing.fallback.forward_original',
      ),
    );
  }
  return items.join(' · ');
}

/** A filtering rule needs the model's verdict even when the output uses the original text. */
export function previewAiMode(draft: RoutingDraft, aiEnabled: boolean): 'live' | 'mock' | 'skip' {
  if (!ruleDraftUsesAi(draft)) return 'skip';
  return aiEnabled ? 'live' : 'skip';
}

export function isGroupDestination(dest: ChannelAliasSummary): boolean {
  if (dest.hasGroupTarget === true) return true;
  return (dest.targets ?? []).some(
    (target) => target.targetType === 'group' || target.isGroup === true,
  );
}

export function isActivePersonalDestination(dest: ChannelAliasSummary): boolean {
  return (
    dest.enabled &&
    dest.kind === 'destination' &&
    (!dest.status || dest.status === 'active') &&
    Boolean(dest.targets?.length) &&
    !isGroupDestination(dest)
  );
}

export function isSinglePersonalDestinationAutoSelectable(
  destinations: readonly ChannelAliasSummary[],
): ChannelAliasSummary | null {
  let candidate: ChannelAliasSummary | null = null;
  for (const destination of destinations) {
    if (!isActivePersonalDestination(destination)) continue;
    if (candidate) return null;
    candidate = destination;
  }
  return candidate;
}
