import { z } from 'zod';
import {
  DEFAULT_MESSAGE_TEMPLATE,
  ROUTING_CONTENT_PRESETS,
  ROUTING_MODES,
  ROUTING_RULE_DEFAULTS,
  ROUTING_RULE_PUSH_LOCALES,
  ROUTING_TEXT_MATCH_MODES,
  routingConditionsSchema,
  type RoutingConditions,
  type RoutingContentPreset,
  type RoutingMode,
  type RoutingRule,
  type RoutingRulePushLocale,
  type RoutingTextMatchMode,
  type TextCondition as RoutingTextCondition,
} from '@mg/shared/contracts';

export const ROUTING_AI_POLICIES = ['inherit', 'force_on', 'skip_fast_path'] as const;
export type RoutingAiPolicy = (typeof ROUTING_AI_POLICIES)[number];

export const ROUTING_AI_FAILURE_FALLBACKS = ['pause', 'forward_original', 'drop'] as const;
export type RoutingAiFailureFallback = (typeof ROUTING_AI_FAILURE_FALLBACKS)[number];

export { ROUTING_TEXT_MATCH_MODES, type RoutingTextMatchMode };

/**
 * User-facing notification policy.
 * - `direct`: never call AI, forward the original message.
 * - `ai_organize`: always notify; AI output only reorganizes the message (never suppresses it).
 * - `ai_filter`: AI decides whether the message is worth notifying (`shouldNotify`).
 */
export { ROUTING_MODES, type RoutingMode };

export const ROUTING_NAME_LIMIT = 120;
export const ROUTING_MODE_LABELS: Record<RoutingMode, string> = {
  direct: '全部发送原文',
  ai_organize: '全部发送 AI 摘要',
  ai_filter: '只发重要消息',
};

/** How the outbound push body is produced. `custom` keeps the legacy template editor. */
export { ROUTING_CONTENT_PRESETS, type RoutingContentPreset };

export { routingConditionsSchema, type RoutingConditions, type RoutingTextCondition };

const channelAliasEntrySchema = z.string().trim().min(1).max(120);

const routingRuleFields = {
  name: z.string().trim().max(ROUTING_NAME_LIMIT).optional(),
  enabled: z.boolean().default(ROUTING_RULE_DEFAULTS.enabled),
  priority: z.number().int().min(0).max(10_000).default(ROUTING_RULE_DEFAULTS.priority),
  stopOnMatch: z.boolean().default(ROUTING_RULE_DEFAULTS.stopOnMatch),
  conditions: routingConditionsSchema.default({}),
  /** Omitted by legacy clients; derived from `aiPolicy` so their behaviour is unchanged. */
  mode: z.enum(ROUTING_MODES).optional(),
  aiPolicy: z.enum(ROUTING_AI_POLICIES).optional(),
  aiFailureFallback: z.enum(ROUTING_AI_FAILURE_FALLBACKS).optional(),
  targetChannelAlias: channelAliasEntrySchema.optional(),
  targetChannelAliases: z.array(channelAliasEntrySchema).min(1).max(20).optional(),
  contentPreset: z.enum(ROUTING_CONTENT_PRESETS).optional(),
  pushLocale: z.enum(ROUTING_RULE_PUSH_LOCALES).optional(),
  messageTemplate: z.string().min(1).max(8000).optional(),
};

interface RulePolicyFields {
  name?: string;
  mode?: RoutingMode;
  aiPolicy?: RoutingAiPolicy;
  aiFailureFallback?: RoutingAiFailureFallback;
  targetChannelAlias?: string;
  targetChannelAliases?: string[];
  contentPreset?: RoutingContentPreset;
  pushLocale?: RoutingRulePushLocale;
  messageTemplate?: string;
}

interface ResolvedRulePolicy {
  name: string;
  mode: RoutingMode;
  aiPolicy: RoutingAiPolicy;
  aiFailureFallback: RoutingAiFailureFallback;
  aiFailureFallbackExplicit: boolean;
  targetChannelAlias: string;
  targetChannelAliases: string[];
  contentPreset: RoutingContentPreset;
  pushLocale: RoutingRulePushLocale;
  messageTemplate: string;
}

export function normalizeTargetChannelAliases(
  aliases?: readonly string[],
  single?: string,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...(aliases ?? []), ...(single ? [single] : [])]) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * New rules default to `direct` + `original` so AI is opt-in.
 * A legacy client that still sends `aiPolicy` keeps its old behaviour (`skip_fast_path` → direct,
 * anything else → ai_filter), and any explicitly supplied template stays a `custom` preset so
 * legacy rendering is byte-identical.
 */
function resolveRulePolicy(input: RulePolicyFields): ResolvedRulePolicy {
  const targetChannelAliases = normalizeTargetChannelAliases(
    input.targetChannelAliases,
    input.targetChannelAlias,
  );
  const targetChannelAlias = targetChannelAliases[0] ?? '';
  const mode: RoutingMode =
    input.mode ??
    (input.aiPolicy
      ? input.aiPolicy === 'skip_fast_path'
        ? 'direct'
        : 'ai_filter'
      : ROUTING_RULE_DEFAULTS.mode);
  const aiPolicy: RoutingAiPolicy =
    input.aiPolicy ??
    (mode === 'direct' ? ROUTING_RULE_DEFAULTS.directAiPolicy : ROUTING_RULE_DEFAULTS.aiPolicy);
  const aiFailureFallbackExplicit = input.aiFailureFallback !== undefined;
  const aiFailureFallback: RoutingAiFailureFallback =
    input.aiFailureFallback ?? ROUTING_RULE_DEFAULTS.aiFailureFallback;
  const pushLocale = input.pushLocale ?? ROUTING_RULE_DEFAULTS.pushLocale;
  const messageTemplate = input.messageTemplate ?? DEFAULT_MESSAGE_TEMPLATE;
  // A `direct` rule never receives AI output, so its implicit preset is the original message
  // rather than a smart preset that would always report a fallback.
  const contentPreset: RoutingContentPreset =
    input.contentPreset ??
    (input.messageTemplate !== undefined
      ? 'custom'
      : mode === 'direct'
        ? ROUTING_RULE_DEFAULTS.directContentPreset
        : ROUTING_RULE_DEFAULTS.contentPreset);
  const trimmedName = input.name?.trim();
  const name =
    trimmedName && trimmedName.length > 0
      ? trimmedName
      : targetChannelAlias
        ? `${ROUTING_MODE_LABELS[mode]} → ${targetChannelAliases.join(', ')}`
        : '通知规则';
  return {
    name,
    mode,
    aiPolicy,
    aiFailureFallback,
    aiFailureFallbackExplicit,
    targetChannelAlias,
    targetChannelAliases,
    contentPreset,
    pushLocale,
    messageTemplate,
  };
}

function validateTargetChannels(
  value: { targetChannelAlias?: string; targetChannelAliases?: string[] },
  ctx: z.RefinementCtx,
): void {
  if (
    normalizeTargetChannelAliases(value.targetChannelAliases, value.targetChannelAlias).length === 0
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['targetChannelAlias'],
      message: 'At least one target channel is required',
    });
  }
}

export const routingRuleInputSchema = z
  .object(routingRuleFields)
  .superRefine(validateTargetChannels)
  .transform((value) => ({ ...value, ...resolveRulePolicy(value) }));
export type RoutingRuleInput = z.infer<typeof routingRuleInputSchema>;

/** Same payload as a rule input plus an optional id, used to preview an unsaved drawer draft. */
export const routingRuleDraftSchema = z
  .object({ ...routingRuleFields, id: z.string().trim().min(1).max(128).optional() })
  .superRefine(validateTargetChannels)
  .transform((value) => ({ ...value, ...resolveRulePolicy(value) }));
export type RoutingRuleDraft = z.infer<typeof routingRuleDraftSchema>;

export const routingRulePatchSchema = z.object({
  name: z.string().trim().min(1).max(ROUTING_NAME_LIMIT).optional(),
  enabled: z.boolean().optional(),
  priority: z.number().int().min(0).max(10_000).optional(),
  stopOnMatch: z.boolean().optional(),
  conditions: routingConditionsSchema.optional(),
  mode: z.enum(ROUTING_MODES).optional(),
  aiPolicy: z.enum(ROUTING_AI_POLICIES).optional(),
  aiFailureFallback: z.enum(ROUTING_AI_FAILURE_FALLBACKS).optional(),
  targetChannelAlias: channelAliasEntrySchema.optional(),
  targetChannelAliases: z.array(channelAliasEntrySchema).min(1).max(20).optional(),
  contentPreset: z.enum(ROUTING_CONTENT_PRESETS).optional(),
  pushLocale: z.enum(ROUTING_RULE_PUSH_LOCALES).optional(),
  messageTemplate: z.string().min(1).max(8000).optional(),
  expectedVersion: z.number().int().positive().optional(),
});
export type RoutingRulePatch = z.infer<typeof routingRulePatchSchema>;

export const routingRuleOrderSchema = z.object({
  ids: z.array(z.string().min(1).max(128)).min(1).max(1000),
});
export type RoutingRuleOrderInput = z.infer<typeof routingRuleOrderSchema>;

export type { RoutingRule };

/** True when the rule needs AI output (category/urgency/shouldNotify) to be evaluated. */
export function hasAiConditions(conditions: RoutingConditions): boolean {
  return (
    (conditions.aiCategories?.length ?? 0) > 0 ||
    (conditions.aiExcludedCategories?.length ?? 0) > 0 ||
    (conditions.aiUrgencies?.length ?? 0) > 0 ||
    conditions.aiShouldNotify !== undefined
  );
}
