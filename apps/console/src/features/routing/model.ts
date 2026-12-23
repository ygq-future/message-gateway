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
  SourceAdapterType,
  SourceType,
  TextCondition,
} from '@mg/shared/contracts';
import type { TranslationKey, TranslateFn } from '@mg/ui';
import type {
  ChannelAliasSummary,
  ChannelTargetSummary,
  PushProviderType,
  PushTargetType,
} from '@mg/shared/contracts';
import { DEFAULT_MESSAGE_TEMPLATE, ROUTING_RULE_DEFAULTS } from '@mg/shared/contracts';
import { knownAiCategory, type AiCategory } from '@mg/shared/contracts';

export function suppressionLabel(reason: string | null | undefined, t: TranslateFn): string {
  if (reason === 'unrouted') return t('hub.audits.status.unrouted');
  if (reason === 'ai_unavailable_paused') return t('hub.routing.preview.pausedFallback');
  if (reason === 'ai_failure_fallback_drop') return t('hub.audits.reason.ai_failure_fallback_drop');
  if (reason === 'ignored_topic') return t('hub.dryRun.routing.ignoredTopic');
  if (reason === 'ai_urgency_filtered') return t('hub.dryRun.routing.urgencyFiltered');
  if (reason === 'ai_category_filtered') return t('hub.dryRun.routing.categoryFiltered');
  if (reason === 'ai_condition_filtered') return t('hub.dryRun.routing.conditionFiltered');
  if (reason === 'ai_should_notify_false') return t('hub.dryRun.routing.suppressed');
  return reason
    ? t('hub.dryRun.routing.suppressedReason', { reason })
    : t('hub.dryRun.routing.suppressed');
}

export const ROUTING_MODES = ['direct', 'ai_organize', 'ai_filter'] as const;
export const ROUTING_CONTENT_PRESETS = ['smart', 'summary_original', 'original', 'custom'] as const;

export const ROUTING_MODE_KEYS = {
  direct: 'hub.routing.mode.direct',
  ai_organize: 'hub.routing.mode.ai_organize',
  ai_filter: 'hub.routing.mode.ai_filter',
} as const satisfies Record<RoutingMode, TranslationKey>;

export const ROUTING_MODE_DESC_KEYS = {
  direct: 'hub.routing.modeOption.directDesc',
  ai_organize: 'hub.routing.modeOption.ai_organizeDesc',
  ai_filter: 'hub.routing.modeOption.ai_filterDesc',
} as const satisfies Record<RoutingMode, TranslationKey>;

/** New rules and new notification setup prefer AI summary only when AI is ready. */
export function defaultNotificationMode(aiReady: boolean): RoutingMode {
  return aiReady ? 'ai_organize' : 'direct';
}

export const ROUTING_PRESET_KEYS = {
  smart: 'hub.routing.preset.smart',
  summary_original: 'hub.routing.preset.summaryOriginal',
  original: 'hub.routing.preset.original',
  custom: 'hub.routing.preset.custom',
} as const satisfies Record<RoutingContentPreset, TranslationKey>;

export const ROUTING_PRESET_HINT_KEYS = {
  smart: 'hub.routing.preset.smartHint',
  summary_original: 'hub.routing.preset.summaryOriginalHint',
  original: 'hub.routing.preset.originalHint',
  custom: 'hub.routing.preset.customHint',
} as const satisfies Record<RoutingContentPreset, TranslationKey>;

export const SOURCE_TYPE_KEYS = {
  email: 'hub.sources.type.email',
  sms: 'hub.sources.type.sms',
  webhook: 'hub.sources.type.webhook',
  custom: 'hub.sources.type.custom',
} as const satisfies Record<SourceType, TranslationKey>;

export const ADAPTER_TYPE_KEYS = {
  generic_json: 'hub.sources.format.json',
  generic_form: 'hub.sources.format.form',
  generic_text: 'hub.sources.format.text',
  android_income_sms_gateway_webhook: 'hub.sources.format.android',
} as const satisfies Record<SourceAdapterType, TranslationKey>;

export const URGENCY_KEYS = {
  low: 'hub.routing.urgency.low',
  normal: 'hub.routing.urgency.normal',
  high: 'hub.routing.urgency.high',
  critical: 'hub.routing.urgency.critical',
} as const satisfies Record<AiUrgency, TranslationKey>;

export const CATEGORY_KEYS = {
  verification: 'hub.routing.category.verification',
  security: 'hub.routing.category.security',
  finance: 'hub.routing.category.finance',
  order: 'hub.routing.category.order',
  logistics: 'hub.routing.category.logistics',
  subscription: 'hub.routing.category.subscription',
  social: 'hub.routing.category.social',
  marketing: 'hub.routing.category.marketing',
  newsletter: 'hub.routing.category.newsletter',
  development: 'hub.routing.category.development',
  system: 'hub.routing.category.system',
  personal: 'hub.routing.category.personal',
  spam: 'hub.routing.category.spam',
  other: 'hub.routing.category.other',
} as const satisfies Record<AiCategory, TranslationKey>;

/**
 * Friendly label for one stored category value. Historical aliases (`otp`, `promo`, `验证码`) show
 * the canonical name, while a value outside the taxonomy keeps its raw text instead of being
 * misreported as "other".
 */
export function categoryLabel(value: string, t: TranslateFn): string {
  const known = knownAiCategory(value);
  return known ? t(CATEGORY_KEYS[known]) : value.trim();
}

/** Stored values outside the taxonomy, so the drawer can still show and clear them. */
export function legacyCategoryValues(values: readonly string[]): string[] {
  return values.filter((entry) => knownAiCategory(entry) === undefined);
}

/** Adds the canonical id once; an existing alias for the same category is kept untouched. */
export function addCategoryValue(values: readonly string[], category: AiCategory): string[] {
  const present = values.some((entry) => knownAiCategory(entry) === category);
  return present ? [...values] : [...values, category];
}

/** Drops every stored spelling of one category, including legacy aliases. */
export function removeCategoryValue(values: readonly string[], category: AiCategory): string[] {
  return values.filter((entry) => knownAiCategory(entry) !== category);
}

export const TEXT_MODE_KEYS = {
  contains: 'hub.routing.mode.contains',
  equals: 'hub.routing.mode.equals',
  regex: 'hub.routing.mode.regex',
} as const satisfies Record<TextCondition['mode'], TranslationKey>;

export const TARGET_TYPE_KEYS = {
  c2c: 'hub.routing.target.c2c',
  group: 'hub.routing.target.group',
  chat: 'hub.routing.target.chat',
} as const satisfies Record<PushTargetType, TranslationKey>;

export const PROVIDER_TYPE_KEYS = {
  qq_official: 'hub.routing.provider.qq_official',
  telegram: 'hub.routing.provider.telegram',
  onebot_v11: 'hub.routing.provider.onebot_v11',
} as const satisfies Record<PushProviderType, TranslationKey>;

/**
 * Readable destination of one binding: the operator's label wins, otherwise the target type and
 * id identify where the push lands. Provider and account stay visible so fan-out is obvious.
 */
export function describeChannelTarget(target: ChannelTargetSummary, t: TranslateFn): string {
  const where = target.label ?? `${t(TARGET_TYPE_KEYS[target.targetType])} ${target.targetId}`;
  return t('hub.routing.target.summary', {
    where,
    provider: t(PROVIDER_TYPE_KEYS[target.providerType]),
    account: target.accountName,
  });
}

export interface ChannelSyncState {
  channels: ReadonlyArray<ChannelAliasSummary>;
  /** The live call failed; `channels` is the last snapshot, possibly empty. */
  stale: boolean;
  error?: string;
}

export interface ChannelSyncNotice {
  tone: 'success' | 'warning' | 'danger';
  message: string;
  /** Show a retry affordance because the failure may be transient. */
  retry: boolean;
}

/**
 * One explicit statement about channel availability. A failed sync never masquerades as "no
 * channels yet": it says the channels are unreachable and offers a retry.
 */
export function channelSyncNotice(sync: ChannelSyncState, t: TranslateFn): ChannelSyncNotice {
  if (sync.stale && sync.channels.length === 0) {
    return {
      tone: 'danger',
      message: t('hub.routing.syncUnavailable', { message: sync.error ?? '' }),
      retry: true,
    };
  }
  if (sync.stale) {
    return { tone: 'warning', message: t('hub.routing.syncStale'), retry: true };
  }
  return {
    tone: 'success',
    message: t('hub.routing.syncOk', { count: sync.channels.length }),
    retry: false,
  };
}

/** Legacy rules keep `custom` + the stock template; the bulk upgrade moves them to `smart`. */
export function isLegacyDefaultTemplate(rule: RoutingRule): boolean {
  return rule.contentPreset === 'custom' && rule.messageTemplate === DEFAULT_MESSAGE_TEMPLATE;
}

export function countUpgradableRules(rules: readonly RoutingRule[]): number {
  return rules.filter(isLegacyDefaultTemplate).length;
}

export interface RuleSummaryContext {
  t: TranslateFn;
  channels?: ReadonlyArray<
    Pick<ChannelAliasSummary, 'alias' | 'displayName'> & {
      targets?: ReadonlyArray<ChannelTargetSummary>;
    }
  >;
  mailboxes?: ReadonlyArray<{ id: string; name: string }>;
}

export interface RuleSummary {
  /** "Which messages" — plain language condition list. */
  messages: string;
  /** "How" — direct / AI organize / AI filter. */
  mode: string;
  /** "Where" — resolved channel name. */
  destination: string;
  /** Readable delivery targets of that channel; empty when the alias is unknown or empty. */
  targets: string[];
  /** "Format" — content preset. */
  format: string;
  /** Secondary facts such as stop-on-match or continue-matching. */
  extras: string[];
  /** True when the rule still uses the stock template and can be bulk-upgraded. */
  upgradable: boolean;
}

function textConditionLabel(condition: TextCondition, field: string, t: TranslateFn): string {
  return t('hub.routing.summary.textCondition', {
    field,
    mode: t(TEXT_MODE_KEYS[condition.mode]),
    value: condition.value,
  });
}

export function describeConditions(
  conditions: RoutingConditions,
  { t, mailboxes = [] }: RuleSummaryContext,
): string[] {
  const parts: string[] = [];
  if (conditions.sourceTypes && conditions.sourceTypes.length > 0) {
    const adapterSuffix = conditions.adapterTypes?.length
      ? ` (${conditions.adapterTypes.map((type) => t(ADAPTER_TYPE_KEYS[type])).join(', ')})`
      : '';
    parts.push(
      conditions.sourceTypes
        .map((type) =>
          type === 'webhook'
            ? `${t(SOURCE_TYPE_KEYS.webhook)}${adapterSuffix}`
            : t(SOURCE_TYPE_KEYS[type]),
        )
        .join(' / '),
    );
  } else if (conditions.adapterTypes && conditions.adapterTypes.length > 0) {
    parts.push(
      `${t(SOURCE_TYPE_KEYS.webhook)} (${conditions.adapterTypes.map((type) => t(ADAPTER_TYPE_KEYS[type])).join(', ')})`,
    );
  }
  if (conditions.mailboxIds && conditions.mailboxIds.length > 0) {
    parts.push(
      conditions.mailboxIds
        .map((id) => mailboxes.find((mailbox) => mailbox.id === id)?.name ?? id)
        .join(' / '),
    );
  }
  if (conditions.sourceKeys && conditions.sourceKeys.length > 0) {
    parts.push(t('hub.routing.summary.sourceKeys', { keys: conditions.sourceKeys.join(', ') }));
  }
  if (conditions.sender) {
    parts.push(textConditionLabel(conditions.sender, t('hub.routing.conditions.sender'), t));
  }
  if (conditions.title) {
    parts.push(textConditionLabel(conditions.title, t('hub.routing.conditions.titleField'), t));
  }
  if (conditions.content) {
    parts.push(textConditionLabel(conditions.content, t('hub.routing.conditions.content'), t));
  }
  if (conditions.aiCategories && conditions.aiCategories.length > 0) {
    parts.push(
      t('hub.routing.summary.aiCategories', {
        categories: conditions.aiCategories.map((entry) => categoryLabel(entry, t)).join(', '),
      }),
    );
  }
  if (conditions.aiExcludedCategories?.length) {
    parts.push(
      t('hub.routing.conditions.exclude') +
        ' ' +
        conditions.aiExcludedCategories.map((entry) => categoryLabel(entry, t)).join(', '),
    );
  }
  if (conditions.aiUrgencies && conditions.aiUrgencies.length > 0) {
    parts.push(
      t('hub.routing.summary.aiUrgencies', {
        urgencies: conditions.aiUrgencies.map((urgency) => t(URGENCY_KEYS[urgency])).join(', '),
      }),
    );
  }
  if (conditions.aiShouldNotify !== undefined) {
    parts.push(
      conditions.aiShouldNotify
        ? t('hub.routing.summary.aiNotifyYes')
        : t('hub.routing.summary.aiNotifyNo'),
    );
  }
  return parts;
}

/** Plain-language summary so a rule can be understood without reading the engine internals. */
export function summarizeRoutingRule(rule: RoutingRule, context: RuleSummaryContext): RuleSummary {
  const { t, channels = [] } = context;
  const parts = describeConditions(rule.conditions, context);
  const aliases =
    rule.targetChannelAliases && rule.targetChannelAliases.length > 0
      ? rule.targetChannelAliases
      : [rule.targetChannelAlias];
  const resolvedNames = aliases.map((alias) => {
    const found = channels.find((entry) => entry.alias === alias);
    return found ? `${found.displayName} (${found.alias})` : alias;
  });
  const matchedChannels = aliases
    .map((alias) => channels.find((entry) => entry.alias === alias))
    .filter((ch): ch is NonNullable<typeof ch> => Boolean(ch));
  const extras: string[] = [
    rule.stopOnMatch
      ? t('hub.routing.summary.stopOnMatch')
      : t('hub.routing.summary.continueMatching'),
  ];
  return {
    messages:
      parts.length > 0
        ? parts.join(t('hub.routing.summary.separator'))
        : t('hub.routing.summary.allMessages'),
    mode: t(ROUTING_MODE_KEYS[rule.mode]),
    destination: resolvedNames.join(', '),
    targets: matchedChannels.flatMap((ch) =>
      (ch.targets ?? []).map((target) => describeChannelTarget(target, t)),
    ),
    format: t(ROUTING_PRESET_KEYS[rule.contentPreset]),
    extras,
    upgradable: isLegacyDefaultTemplate(rule),
  };
}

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
  adapterTypes: SourceAdapterType[];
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
    sourceTypes: (() => {
      const raw = conditions.sourceTypes ?? [];
      if (raw.includes('sms') && !raw.includes('webhook')) {
        return Array.from(new Set([...raw.filter((entry) => entry !== 'sms'), 'webhook']));
      }
      return [...raw];
    })(),
    adapterTypes: (() => {
      if (conditions.adapterTypes?.length) return [...conditions.adapterTypes];
      if (conditions.sourceTypes?.includes('sms')) return ['android_income_sms_gateway_webhook'];
      return [];
    })(),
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
    ...(draft.sourceTypes.includes('webhook') && draft.adapterTypes.length > 0
      ? { adapterTypes: draft.adapterTypes }
      : {}),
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
