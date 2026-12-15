import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { WebhookHubDbHandle } from '../db';
import { routingRules, type RoutingRuleInsert, type RoutingRuleRow } from '../db/schema';
import { DEFAULT_MESSAGE_TEMPLATE, ROUTING_RULE_DEFAULTS } from '../../defaults';
import { compileSafePattern, RedactionRuleError } from '../redaction/regex-safety';
import {
  ROUTING_AI_FAILURE_FALLBACKS,
  ROUTING_AI_POLICIES,
  ROUTING_CONTENT_PRESETS,
  ROUTING_MODES,
  routingConditionsSchema,
  type RoutingAiPolicy,
  type RoutingConditions,
  type RoutingMode,
  type RoutingRule,
  type RoutingRuleInput,
  type RoutingRulePatch,
} from './types';

export class RoutingValidationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RoutingValidationError';
  }
}

function assertSafeTextConditions(conditions: RoutingConditions): void {
  for (const [field, condition] of Object.entries({
    sender: conditions.sender,
    title: conditions.title,
    content: conditions.content,
  })) {
    if (condition?.mode !== 'regex') continue;
    try {
      compileSafePattern(condition.value, condition.caseSensitive ? '' : 'i');
    } catch (err) {
      if (err instanceof RedactionRuleError) {
        throw new RoutingValidationError(`Rule condition "${field}" has an unsafe regex`, {
          cause: err,
        });
      }
      throw err;
    }
  }
}

function parseStoredConditions(raw: string): RoutingConditions {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (err) {
    throw new Error('Invalid JSON in routing_rules.conditions_json', { cause: err });
  }
  const parsed = routingConditionsSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new Error('Invalid stored routing rule conditions');
  }
  return parsed.data;
}

function parseEnum<T extends string>(value: string, values: readonly T[], column: string): T {
  if ((values as readonly string[]).includes(value)) return value as T;
  throw new Error(`Invalid stored routing_rules.${column} value "${value}"`);
}

/** The DB keeps `ai_policy` in sync with `mode` so both views of the policy agree. */
function aiPolicyForMode(mode: RoutingMode): RoutingAiPolicy {
  return mode === 'direct' ? ROUTING_RULE_DEFAULTS.directAiPolicy : ROUTING_RULE_DEFAULTS.aiPolicy;
}

function rowToRoutingRule(row: RoutingRuleRow): RoutingRule {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    priority: row.priority,
    stopOnMatch: row.stopOnMatch,
    conditions: parseStoredConditions(row.conditionsJson),
    mode: parseEnum(row.mode, ROUTING_MODES, 'mode'),
    aiPolicy: parseEnum(row.aiPolicy, ROUTING_AI_POLICIES, 'ai_policy'),
    aiFailureFallback: parseEnum(
      row.aiFailureFallback,
      ROUTING_AI_FAILURE_FALLBACKS,
      'ai_failure_fallback',
    ),
    targetChannelAlias: row.targetChannelAlias,
    contentPreset: parseEnum(row.contentPreset, ROUTING_CONTENT_PRESETS, 'content_preset'),
    messageTemplate: row.messageTemplate,
    maskPushContent: row.maskPushContent,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function listRoutingRules(handle: WebhookHubDbHandle): RoutingRule[] {
  return handle.db
    .select()
    .from(routingRules)
    .orderBy(asc(routingRules.priority), asc(routingRules.createdAt), asc(routingRules.id))
    .all()
    .map(rowToRoutingRule);
}

export function listEnabledRoutingRules(handle: WebhookHubDbHandle): RoutingRule[] {
  return handle.db
    .select()
    .from(routingRules)
    .where(eq(routingRules.enabled, true))
    .orderBy(asc(routingRules.priority), asc(routingRules.createdAt), asc(routingRules.id))
    .all()
    .map(rowToRoutingRule);
}

export function findRoutingRuleById(
  handle: WebhookHubDbHandle,
  id: string,
): RoutingRule | undefined {
  const row = handle.db.select().from(routingRules).where(eq(routingRules.id, id)).get();
  return row ? rowToRoutingRule(row) : undefined;
}

export function createRoutingRule(
  handle: WebhookHubDbHandle,
  input: RoutingRuleInput,
  nowMs = Date.now(),
): RoutingRule {
  assertSafeTextConditions(input.conditions);
  const id = randomUUID();
  const nowIso = new Date(nowMs).toISOString();
  const values: RoutingRuleInsert = {
    id,
    name: input.name,
    enabled: input.enabled,
    priority: input.priority,
    stopOnMatch: input.stopOnMatch,
    conditionsJson: JSON.stringify(input.conditions),
    mode: input.mode,
    aiPolicy: input.aiPolicy ?? aiPolicyForMode(input.mode),
    aiFailureFallback: input.aiFailureFallback,
    targetChannelAlias: input.targetChannelAlias,
    contentPreset: input.contentPreset,
    messageTemplate: input.messageTemplate,
    maskPushContent: input.maskPushContent,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  handle.db.insert(routingRules).values(values).run();
  const created = findRoutingRuleById(handle, id);
  if (!created) throw new Error('Created routing rule could not be reloaded');
  return created;
}

export function updateRoutingRule(
  handle: WebhookHubDbHandle,
  id: string,
  patch: RoutingRulePatch,
  nowMs = Date.now(),
): RoutingRule | undefined {
  const existing = findRoutingRuleById(handle, id);
  if (!existing) return undefined;

  if (patch.conditions) assertSafeTextConditions(patch.conditions);
  // A legacy client that only PATCHes `aiPolicy` keeps its old semantics.
  const mode =
    patch.mode ??
    (patch.aiPolicy
      ? patch.aiPolicy === 'skip_fast_path'
        ? 'direct'
        : 'ai_filter'
      : existing.mode);
  const contentPreset = patch.contentPreset ?? existing.contentPreset;
  const messageTemplate = patch.messageTemplate ?? existing.messageTemplate;
  handle.db
    .update(routingRules)
    .set({
      name: patch.name ?? existing.name,
      enabled: patch.enabled ?? existing.enabled,
      priority: patch.priority ?? existing.priority,
      stopOnMatch: patch.stopOnMatch ?? existing.stopOnMatch,
      conditionsJson: JSON.stringify(patch.conditions ?? existing.conditions),
      mode,
      aiPolicy: patch.aiPolicy ?? (patch.mode ? aiPolicyForMode(mode) : existing.aiPolicy),
      aiFailureFallback: patch.aiFailureFallback ?? existing.aiFailureFallback,
      targetChannelAlias: patch.targetChannelAlias ?? existing.targetChannelAlias,
      contentPreset,
      messageTemplate,
      maskPushContent: patch.maskPushContent ?? existing.maskPushContent,
      updatedAt: new Date(nowMs).toISOString(),
    })
    .where(eq(routingRules.id, id))
    .run();
  return findRoutingRuleById(handle, id);
}

export function deleteRoutingRule(handle: WebhookHubDbHandle, id: string): boolean {
  const removed = handle.db
    .delete(routingRules)
    .where(eq(routingRules.id, id))
    .returning({ id: routingRules.id })
    .all();
  return removed.length > 0;
}

/**
 * Moves rules still on the shipped default template to the `smart` preset. Rules already on a
 * preset, or on a hand-written template, are left untouched so nobody loses a customization.
 */
export function upgradeDefaultTemplateRules(
  handle: WebhookHubDbHandle,
  nowMs = Date.now(),
): { rules: RoutingRule[]; upgraded: number } {
  const candidates = handle.db
    .select({ id: routingRules.id })
    .from(routingRules)
    .where(
      and(
        eq(routingRules.messageTemplate, DEFAULT_MESSAGE_TEMPLATE),
        eq(routingRules.contentPreset, 'custom'),
      ),
    )
    .all();

  if (candidates.length > 0) {
    const nowIso = new Date(nowMs).toISOString();
    handle.client.transaction(() => {
      for (const row of candidates) {
        handle.db
          .update(routingRules)
          .set({ contentPreset: ROUTING_RULE_DEFAULTS.contentPreset, updatedAt: nowIso })
          .where(eq(routingRules.id, row.id))
          .run();
      }
    })();
  }
  return { rules: listRoutingRules(handle), upgraded: candidates.length };
}

/** Rewrites priorities to the requested order (`index * 10`, so single rules stay insertable). */
export function reorderRoutingRules(
  handle: WebhookHubDbHandle,
  ids: readonly string[],
  nowMs = Date.now(),
): RoutingRule[] {
  const unique = new Set(ids);
  if (unique.size !== ids.length) {
    throw new RoutingValidationError('Routing rule order contains duplicate ids');
  }
  const existing = new Map(listRoutingRules(handle).map((rule) => [rule.id, rule]));
  for (const id of ids) {
    if (!existing.has(id)) {
      throw new RoutingValidationError(`Routing rule "${id}" not found`);
    }
  }
  const nowIso = new Date(nowMs).toISOString();
  handle.client.transaction(() => {
    ids.forEach((id, index) => {
      handle.db
        .update(routingRules)
        .set({ priority: index * ROUTING_RULE_DEFAULTS.priorityStep, updatedAt: nowIso })
        .where(eq(routingRules.id, id))
        .run();
    });
  })();
  return listRoutingRules(handle);
}
