import { pushUrgencySchema, sourceTypeSchema } from '@mg/shared';
import { z } from 'zod';
import { DEFAULT_MESSAGE_TEMPLATE, ROUTING_RULE_DEFAULTS } from '../../defaults';

export const ROUTING_AI_POLICIES = ['inherit', 'force_on', 'skip_fast_path'] as const;
export type RoutingAiPolicy = (typeof ROUTING_AI_POLICIES)[number];

export const ROUTING_AI_FAILURE_FALLBACKS = ['forward_original', 'drop'] as const;
export type RoutingAiFailureFallback = (typeof ROUTING_AI_FAILURE_FALLBACKS)[number];

export const ROUTING_TEXT_MATCH_MODES = ['contains', 'equals', 'regex'] as const;
export type RoutingTextMatchMode = (typeof ROUTING_TEXT_MATCH_MODES)[number];

/**
 * User-facing notification policy.
 * - `direct`: never call AI, forward the original message.
 * - `ai_organize`: always notify; AI output only reorganizes the message (never suppresses it).
 * - `ai_filter`: AI decides whether the message is worth notifying (`shouldNotify`).
 */
export const ROUTING_MODES = ['direct', 'ai_organize', 'ai_filter'] as const;
export type RoutingMode = (typeof ROUTING_MODES)[number];

/** How the outbound push body is produced. `custom` keeps the legacy template editor. */
export const ROUTING_CONTENT_PRESETS = ['smart', 'summary_original', 'original', 'custom'] as const;
export type RoutingContentPreset = (typeof ROUTING_CONTENT_PRESETS)[number];

const routingTextConditionSchema = z.object({
  mode: z.enum(ROUTING_TEXT_MATCH_MODES).default('contains'),
  value: z.string().trim().min(1).max(2000),
  caseSensitive: z.boolean().default(false),
});
export type RoutingTextCondition = z.infer<typeof routingTextConditionSchema>;

export const routingConditionsSchema = z.object({
  /** External webhook source keys. Internal mail routing should use `mailboxIds`. */
  sourceKeys: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  /** Internal Mail Collector mailbox ids (`event.metadata.accountId`). */
  mailboxIds: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  sourceTypes: z.array(sourceTypeSchema).max(4).optional(),
  sender: routingTextConditionSchema.optional(),
  title: routingTextConditionSchema.optional(),
  content: routingTextConditionSchema.optional(),
  aiCategories: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  aiUrgencies: z.array(pushUrgencySchema).max(4).optional(),
  aiShouldNotify: z.boolean().optional(),
});
export type RoutingConditions = z.infer<typeof routingConditionsSchema>;

const routingRuleFields = {
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean().default(ROUTING_RULE_DEFAULTS.enabled),
  priority: z.number().int().min(0).max(10_000).default(ROUTING_RULE_DEFAULTS.priority),
  stopOnMatch: z.boolean().default(ROUTING_RULE_DEFAULTS.stopOnMatch),
  conditions: routingConditionsSchema.default({}),
  /** Omitted by legacy clients; derived from `aiPolicy` so their behaviour is unchanged. */
  mode: z.enum(ROUTING_MODES).optional(),
  aiPolicy: z.enum(ROUTING_AI_POLICIES).optional(),
  aiFailureFallback: z
    .enum(ROUTING_AI_FAILURE_FALLBACKS)
    .default(ROUTING_RULE_DEFAULTS.aiFailureFallback),
  targetChannelAlias: z.string().trim().min(1).max(120),
  contentPreset: z.enum(ROUTING_CONTENT_PRESETS).optional(),
  messageTemplate: z.string().min(1).max(8000).optional(),
  maskPushContent: z.boolean().default(ROUTING_RULE_DEFAULTS.maskPushContent),
};

interface RulePolicyFields {
  mode?: RoutingMode;
  aiPolicy?: RoutingAiPolicy;
  contentPreset?: RoutingContentPreset;
  messageTemplate?: string;
}

interface ResolvedRulePolicy {
  mode: RoutingMode;
  aiPolicy: RoutingAiPolicy;
  contentPreset: RoutingContentPreset;
  messageTemplate: string;
}

/**
 * New rules default to `ai_organize` + `smart`, so mail is organized without letting AI drop it.
 * A legacy client that still sends `aiPolicy` keeps its old behaviour (`skip_fast_path` → direct,
 * anything else → ai_filter), and any explicitly supplied template stays a `custom` preset so
 * legacy rendering is byte-identical.
 */
function resolveRulePolicy(input: RulePolicyFields): ResolvedRulePolicy {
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
  return { mode, aiPolicy, contentPreset, messageTemplate };
}

export const routingRuleInputSchema = z
  .object(routingRuleFields)
  .transform((value) => ({ ...value, ...resolveRulePolicy(value) }));
export type RoutingRuleInput = z.infer<typeof routingRuleInputSchema>;

/** Same payload as a rule input plus an optional id, used to preview an unsaved drawer draft. */
export const routingRuleDraftSchema = z
  .object({ ...routingRuleFields, id: z.string().trim().min(1).max(128).optional() })
  .transform((value) => ({ ...value, ...resolveRulePolicy(value) }));
export type RoutingRuleDraft = z.infer<typeof routingRuleDraftSchema>;

export const routingRulePatchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  priority: z.number().int().min(0).max(10_000).optional(),
  stopOnMatch: z.boolean().optional(),
  conditions: routingConditionsSchema.optional(),
  mode: z.enum(ROUTING_MODES).optional(),
  aiPolicy: z.enum(ROUTING_AI_POLICIES).optional(),
  aiFailureFallback: z.enum(ROUTING_AI_FAILURE_FALLBACKS).optional(),
  targetChannelAlias: z.string().trim().min(1).max(120).optional(),
  contentPreset: z.enum(ROUTING_CONTENT_PRESETS).optional(),
  messageTemplate: z.string().min(1).max(8000).optional(),
  maskPushContent: z.boolean().optional(),
});
export type RoutingRulePatch = z.infer<typeof routingRulePatchSchema>;

export const routingRuleOrderSchema = z.object({
  ids: z.array(z.string().min(1).max(128)).min(1).max(1000),
});
export type RoutingRuleOrderInput = z.infer<typeof routingRuleOrderSchema>;

export interface RoutingRule {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  stopOnMatch: boolean;
  conditions: RoutingConditions;
  mode: RoutingMode;
  aiPolicy: RoutingAiPolicy;
  aiFailureFallback: RoutingAiFailureFallback;
  targetChannelAlias: string;
  contentPreset: RoutingContentPreset;
  messageTemplate: string;
  maskPushContent: boolean;
  createdAt: string;
  updatedAt: string;
}

/** True when the rule needs AI output (category/urgency/shouldNotify) to be evaluated. */
export function hasAiConditions(conditions: RoutingConditions): boolean {
  return (
    conditions.aiCategories !== undefined ||
    conditions.aiUrgencies !== undefined ||
    conditions.aiShouldNotify !== undefined
  );
}
