import type { TranslationKey, TranslateFn } from '@mg/ui';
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
  SourceType,
  TextCondition,
} from '../../api';

export const ROUTING_MODES = ['direct', 'ai_organize', 'ai_filter'] as const;
export const ROUTING_CONTENT_PRESETS = ['smart', 'summary_original', 'original', 'custom'] as const;

export const ROUTING_MODE_KEYS = {
  direct: 'hub.routing.mode.direct',
  ai_organize: 'hub.routing.mode.ai_organize',
  ai_filter: 'hub.routing.mode.ai_filter',
} as const satisfies Record<RoutingMode, TranslationKey>;

export const ROUTING_MODE_HINT_KEYS = {
  direct: 'hub.routing.mode.directHint',
  ai_organize: 'hub.routing.mode.ai_organizeHint',
  ai_filter: 'hub.routing.mode.ai_filterHint',
} as const satisfies Record<RoutingMode, TranslationKey>;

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

export const URGENCY_KEYS = {
  low: 'hub.routing.urgency.low',
  normal: 'hub.routing.urgency.normal',
  high: 'hub.routing.urgency.high',
  critical: 'hub.routing.urgency.critical',
} as const satisfies Record<AiUrgency, TranslationKey>;

export const TEXT_MODE_KEYS = {
  contains: 'hub.routing.mode.contains',
  equals: 'hub.routing.mode.equals',
  regex: 'hub.routing.mode.regex',
} as const satisfies Record<TextCondition['mode'], TranslationKey>;

/** Legacy rules keep `custom` + the stock template; the bulk upgrade moves them to `smart`. */
export function isLegacyDefaultTemplate(rule: RoutingRule): boolean {
  return rule.contentPreset === 'custom' && rule.messageTemplate === DEFAULT_MESSAGE_TEMPLATE;
}

export function countUpgradableRules(rules: readonly RoutingRule[]): number {
  return rules.filter(isLegacyDefaultTemplate).length;
}

export interface RuleSummaryContext {
  t: TranslateFn;
  channels?: ReadonlyArray<{ alias: string; displayName: string }>;
  mailboxes?: ReadonlyArray<{ id: string; name: string }>;
}

export interface RuleSummary {
  /** "Which messages" — plain language condition list. */
  messages: string;
  /** "How" — direct / AI organize / AI filter. */
  mode: string;
  /** "Where" — resolved channel name. */
  destination: string;
  /** "Format" — content preset. */
  format: string;
  /** Secondary facts such as stop-on-match or outbound masking. */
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

function describeConditions(
  conditions: RoutingConditions,
  { t, mailboxes = [] }: RuleSummaryContext,
): string[] {
  const parts: string[] = [];
  if (conditions.sourceTypes && conditions.sourceTypes.length > 0) {
    parts.push(conditions.sourceTypes.map((type) => t(SOURCE_TYPE_KEYS[type])).join(' / '));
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
      t('hub.routing.summary.aiCategories', { categories: conditions.aiCategories.join(', ') }),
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
  const channel = channels.find((entry) => entry.alias === rule.targetChannelAlias);
  const extras: string[] = [
    rule.stopOnMatch
      ? t('hub.routing.summary.stopOnMatch')
      : t('hub.routing.summary.continueMatching'),
  ];
  if (rule.maskPushContent) extras.push(t('hub.routing.summary.masked'));
  return {
    messages:
      parts.length > 0
        ? parts.join(t('hub.routing.summary.separator'))
        : t('hub.routing.summary.allMessages'),
    mode: t(ROUTING_MODE_KEYS[rule.mode]),
    destination: channel ? `${channel.displayName} (${channel.alias})` : rule.targetChannelAlias,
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
  maskPushContent: boolean;
  mode: RoutingMode;
  contentPreset: RoutingContentPreset;
  channel: string;
  manualChannel: string;
  aiPolicy: AiPipelinePolicy;
  fallback: AiFailureFallback;
  sourceKeys: string;
  sourceTypes: SourceType[];
  mailboxIds: string[];
  sender: TextConditionDraft;
  title: TextConditionDraft;
  content: TextConditionDraft;
  aiCategories: string;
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

export function toRoutingDraft(rule: RoutingRule | null): RoutingDraft {
  const conditions = rule?.conditions ?? {};
  return {
    name: rule?.name ?? '',
    enabled: rule?.enabled ?? true,
    priority: String(rule?.priority ?? ROUTING_RULE_DEFAULTS.priority),
    stopOnMatch: rule?.stopOnMatch ?? ROUTING_RULE_DEFAULTS.stopOnMatch,
    maskPushContent: rule?.maskPushContent ?? ROUTING_RULE_DEFAULTS.maskPushContent,
    mode: rule?.mode ?? ROUTING_RULE_DEFAULTS.mode,
    contentPreset: rule?.contentPreset ?? ROUTING_RULE_DEFAULTS.contentPreset,
    channel: rule?.targetChannelAlias ?? '',
    manualChannel: '',
    aiPolicy: rule?.aiPolicy ?? ROUTING_RULE_DEFAULTS.aiPolicy,
    fallback: rule?.aiFailureFallback ?? ROUTING_RULE_DEFAULTS.aiFailureFallback,
    sourceKeys: conditions.sourceKeys?.join(', ') ?? '',
    sourceTypes: conditions.sourceTypes ?? [],
    mailboxIds: conditions.mailboxIds ?? [],
    sender: textDraft(conditions.sender),
    title: textDraft(conditions.title),
    content: textDraft(conditions.content),
    aiCategories: conditions.aiCategories?.join(', ') ?? '',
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
  const aiCategories = splitList(draft.aiCategories);
  const sender = textCondition(draft.sender);
  const title = textCondition(draft.title);
  const content = textCondition(draft.content);
  return {
    ...(sourceKeys.length > 0 ? { sourceKeys } : {}),
    ...(draft.sourceTypes.length > 0 ? { sourceTypes: draft.sourceTypes } : {}),
    ...(draft.mailboxIds.length > 0 ? { mailboxIds: draft.mailboxIds } : {}),
    ...(sender ? { sender } : {}),
    ...(title ? { title } : {}),
    ...(content ? { content } : {}),
    ...(aiCategories.length > 0 ? { aiCategories } : {}),
    ...(draft.aiUrgencies.length > 0 ? { aiUrgencies: draft.aiUrgencies } : {}),
    ...(draft.notify === 'any' ? {} : { aiShouldNotify: draft.notify === 'yes' }),
  };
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
export function buildRoutingPayload(draft: RoutingDraft, channelAlias: string): RoutingRuleInput {
  const priority = Number(draft.priority);
  return {
    name: draft.name.trim(),
    enabled: draft.enabled,
    priority,
    stopOnMatch: draft.stopOnMatch,
    conditions: buildConditions(draft),
    mode: draft.mode,
    contentPreset: draft.contentPreset,
    aiPolicy: syncAiPolicy(draft.mode, draft.aiPolicy),
    aiFailureFallback: draft.fallback,
    targetChannelAlias: channelAlias,
    messageTemplate: draft.template,
    maskPushContent: draft.maskPushContent,
  };
}

export type RoutingDraftErrorKey = 'name' | 'channel' | 'priority' | 'template';

/** Validates the draft and returns the offending field so the drawer can focus it. */
export function validateRoutingDraft(
  draft: RoutingDraft,
  channelAlias: string,
): RoutingDraftErrorKey | null {
  if (!draft.name.trim()) return 'name';
  if (!channelAlias) return 'channel';
  const priority = Number(draft.priority);
  if (!Number.isInteger(priority) || priority < 0 || priority > 10_000) return 'priority';
  // The server rejects an empty template, and only `custom` renders one; other presets keep the
  // stored text verbatim so switching back restores the operator's own template.
  if (draft.contentPreset === 'custom' && !draft.template.trim()) return 'template';
  return null;
}

/** A filtering rule needs the model's verdict even when the output uses the original text. */
export function previewAiMode(draft: RoutingDraft, aiEnabled: boolean): 'live' | 'mock' | 'skip' {
  if (draft.mode === 'direct') return 'skip';
  return aiEnabled ? 'live' : 'skip';
}

/** Resolves the effective channel alias from the synced selector or the manual override. */
export function draftChannelAlias(draft: RoutingDraft): string {
  return draft.manualChannel.trim() || draft.channel.trim();
}
