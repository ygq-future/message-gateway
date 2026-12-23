import { randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { WebhookHubDbHandle } from '../db';
import { routingRules, type RoutingRuleInsert, type RoutingRuleRow } from '../db/schema';
import {
  DEFAULT_MESSAGE_TEMPLATE,
  ROUTING_RULE_DEFAULTS,
  ROUTING_RULE_PUSH_LOCALES,
} from '@mg/shared/contracts';
import { compileSafePattern, RedactionRuleError } from '../redaction/regex-safety';
import {
  ROUTING_AI_FAILURE_FALLBACKS,
  ROUTING_AI_POLICIES,
  ROUTING_CONTENT_PRESETS,
  ROUTING_MODES,
  normalizeTargetChannelAliases,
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

export class RoutingConflictError extends Error {
  readonly currentRule: RoutingRule;

  constructor(currentRule: RoutingRule, message = 'Routing rule was modified elsewhere') {
    super(message);
    this.name = 'RoutingConflictError';
    this.currentRule = currentRule;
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

function parseStoredTargetAliases(raw: string | null, primary: string): string[] {
  if (!raw) return primary ? [primary] : [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return primary ? [primary] : [];
    const list = parsed.filter((item): item is string => typeof item === 'string');
    const normalized = normalizeTargetChannelAliases(list, primary);
    return normalized.length > 0 ? normalized : primary ? [primary] : [];
  } catch {
    return primary ? [primary] : [];
  }
}

function rowToRoutingRule(row: RoutingRuleRow): RoutingRule {
  const targetChannelAliases = parseStoredTargetAliases(
    row.targetChannelAliasesJson,
    row.targetChannelAlias,
  );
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
    aiFailureFallbackExplicit: row.aiFailureFallbackExplicit,
    targetChannelAlias: targetChannelAliases[0] ?? row.targetChannelAlias,
    targetChannelAliases,
    contentPreset: parseEnum(row.contentPreset, ROUTING_CONTENT_PRESETS, 'content_preset'),
    pushLocale: parseEnum(row.pushLocale, ROUTING_RULE_PUSH_LOCALES, 'push_locale'),
    messageTemplate: row.messageTemplate,
    version: row.version,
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
  const targetChannelAliases = normalizeTargetChannelAliases(
    input.targetChannelAliases,
    input.targetChannelAlias,
  );
  const targetChannelAlias = targetChannelAliases[0] ?? '';
  if (!targetChannelAlias) {
    throw new RoutingValidationError('At least one target channel is required');
  }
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
    aiFailureFallbackExplicit: input.aiFailureFallbackExplicit,
    targetChannelAlias,
    targetChannelAliasesJson: JSON.stringify(targetChannelAliases),
    version: 1,
    contentPreset: input.contentPreset,
    pushLocale: input.pushLocale,
    messageTemplate: input.messageTemplate,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  handle.db.insert(routingRules).values(values).run();
  const created = findRoutingRuleById(handle, id);
  if (!created) throw new Error('Created routing rule could not be reloaded');
  return created;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',')}}`;
}

export function updateRoutingRule(
  handle: WebhookHubDbHandle,
  id: string,
  patch: RoutingRulePatch,
  nowMs = Date.now(),
): RoutingRule | undefined {
  const existing = findRoutingRuleById(handle, id);
  if (!existing) return undefined;

  if (patch.expectedVersion !== undefined && existing.version !== patch.expectedVersion) {
    throw new RoutingConflictError(existing);
  }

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
  const nextAliases =
    patch.targetChannelAliases !== undefined || patch.targetChannelAlias !== undefined
      ? normalizeTargetChannelAliases(patch.targetChannelAliases, patch.targetChannelAlias)
      : existing.targetChannelAliases;
  const nextPrimaryAlias = nextAliases[0] ?? existing.targetChannelAlias;
  if (!nextPrimaryAlias) {
    throw new RoutingValidationError('At least one target channel is required');
  }
  const aiFailureFallback = patch.aiFailureFallback ?? existing.aiFailureFallback;
  const aiFailureFallbackExplicit =
    patch.aiFailureFallback !== undefined ? true : existing.aiFailureFallbackExplicit;
  const nextName = patch.name ?? existing.name;
  const nextEnabled = patch.enabled ?? existing.enabled;
  const nextPriority = patch.priority ?? existing.priority;
  const nextStopOnMatch = patch.stopOnMatch ?? existing.stopOnMatch;
  const nextConditions = patch.conditions ?? existing.conditions;
  const nextConditionsJson = JSON.stringify(nextConditions);
  const nextAiPolicy = patch.aiPolicy ?? (patch.mode ? aiPolicyForMode(mode) : existing.aiPolicy);
  const nextAliasesJson = JSON.stringify(nextAliases);
  const nextPushLocale = patch.pushLocale ?? existing.pushLocale;

  if (
    nextName === existing.name &&
    nextEnabled === existing.enabled &&
    nextPriority === existing.priority &&
    nextStopOnMatch === existing.stopOnMatch &&
    canonicalJson(nextConditions) === canonicalJson(existing.conditions) &&
    mode === existing.mode &&
    nextAiPolicy === existing.aiPolicy &&
    aiFailureFallback === existing.aiFailureFallback &&
    aiFailureFallbackExplicit === existing.aiFailureFallbackExplicit &&
    nextPrimaryAlias === existing.targetChannelAlias &&
    nextAliasesJson === JSON.stringify(existing.targetChannelAliases) &&
    contentPreset === existing.contentPreset &&
    nextPushLocale === existing.pushLocale &&
    messageTemplate === existing.messageTemplate
  ) {
    return existing;
  }

  handle.db
    .update(routingRules)
    .set({
      name: nextName,
      enabled: nextEnabled,
      priority: nextPriority,
      stopOnMatch: nextStopOnMatch,
      conditionsJson: nextConditionsJson,
      mode,
      aiPolicy: nextAiPolicy,
      aiFailureFallback,
      aiFailureFallbackExplicit,
      targetChannelAlias: nextPrimaryAlias,
      targetChannelAliasesJson: nextAliasesJson,
      version: existing.version + 1,
      contentPreset,
      pushLocale: nextPushLocale,
      messageTemplate,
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
          .set({
            contentPreset: ROUTING_RULE_DEFAULTS.contentPreset,
            version: sql`${routingRules.version} + 1`,
            updatedAt: nowIso,
          })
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
  const changes: Array<{ id: string; priority: number }> = [];
  ids.forEach((id, index) => {
    const nextPriority = index * ROUTING_RULE_DEFAULTS.priorityStep;
    if (existing.get(id)?.priority !== nextPriority) {
      changes.push({ id, priority: nextPriority });
    }
  });
  if (changes.length === 0) return listRoutingRules(handle);

  const nowIso = new Date(nowMs).toISOString();
  handle.client.transaction(() => {
    for (const change of changes) {
      handle.db
        .update(routingRules)
        .set({ priority: change.priority, updatedAt: nowIso })
        .where(eq(routingRules.id, change.id))
        .run();
    }
  })();
  return listRoutingRules(handle);
}
