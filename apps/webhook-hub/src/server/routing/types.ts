import { pushUrgencySchema, sourceTypeSchema } from '@mg/shared';
import { z } from 'zod';

export const ROUTING_AI_POLICIES = ['inherit', 'force_on', 'skip_fast_path'] as const;
export type RoutingAiPolicy = (typeof ROUTING_AI_POLICIES)[number];

export const ROUTING_AI_FAILURE_FALLBACKS = ['forward_original', 'drop'] as const;
export type RoutingAiFailureFallback = (typeof ROUTING_AI_FAILURE_FALLBACKS)[number];

export const ROUTING_TEXT_MATCH_MODES = ['contains', 'equals', 'regex'] as const;
export type RoutingTextMatchMode = (typeof ROUTING_TEXT_MATCH_MODES)[number];

export const DEFAULT_MESSAGE_TEMPLATE = '{{event.title}}\n\n{{event.content}}';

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

export const routingRuleInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean().default(true),
  priority: z.number().int().min(0).max(10_000).default(100),
  stopOnMatch: z.boolean().default(true),
  conditions: routingConditionsSchema.default({}),
  aiPolicy: z.enum(ROUTING_AI_POLICIES).default('inherit'),
  aiFailureFallback: z.enum(ROUTING_AI_FAILURE_FALLBACKS).default('forward_original'),
  targetChannelAlias: z.string().trim().min(1).max(120),
  messageTemplate: z.string().min(1).max(8000).default(DEFAULT_MESSAGE_TEMPLATE),
  maskPushContent: z.boolean().default(false),
});
export type RoutingRuleInput = z.infer<typeof routingRuleInputSchema>;

export const routingRulePatchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  priority: z.number().int().min(0).max(10_000).optional(),
  stopOnMatch: z.boolean().optional(),
  conditions: routingConditionsSchema.optional(),
  aiPolicy: z.enum(ROUTING_AI_POLICIES).optional(),
  aiFailureFallback: z.enum(ROUTING_AI_FAILURE_FALLBACKS).optional(),
  targetChannelAlias: z.string().trim().min(1).max(120).optional(),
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
  aiPolicy: RoutingAiPolicy;
  aiFailureFallback: RoutingAiFailureFallback;
  targetChannelAlias: string;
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
