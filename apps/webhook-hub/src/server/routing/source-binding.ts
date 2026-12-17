import { INTERNAL_MAIL_SOURCE_KEY } from '@mg/shared/contracts';
import { eq } from 'drizzle-orm';
import type { CanonicalEvent } from '@mg/shared';
import type { AiReadinessState } from '../ai/readiness';
import { validateRuleAiChange } from '../ai/readiness';
import type { WebhookHubDbHandle } from '../db';
import { sourceNotificationStates } from '../db/schema';
import {
  createRoutingRule,
  findRoutingRuleById,
  listRoutingRules,
  RoutingConflictError,
  updateRoutingRule,
} from './store';
import {
  hasAiConditions,
  ROUTING_MODE_LABELS,
  ROUTING_NAME_LIMIT,
  routingRuleInputSchema,
  type RoutingMode,
  type RoutingRule,
} from './types';

export type SourceRefKind = 'mailbox' | 'webhook';

export interface ParsedSourceRef {
  raw: string;
  kind: SourceRefKind;
  key: string;
}

export function makeSourceRef(kind: SourceRefKind, idOrKey: string): string {
  return `${kind}:${idOrKey}`;
}

export function parseSourceRef(sourceRef: string): ParsedSourceRef | null {
  if (sourceRef.startsWith('mailbox:') && sourceRef.length > 'mailbox:'.length) {
    return { raw: sourceRef, kind: 'mailbox', key: sourceRef.slice('mailbox:'.length) };
  }
  if (sourceRef.startsWith('webhook:') && sourceRef.length > 'webhook:'.length) {
    return { raw: sourceRef, kind: 'webhook', key: sourceRef.slice('webhook:'.length) };
  }
  return null;
}

export function sourceRefFromEvent(event: CanonicalEvent, origin: 'hook' | 'internal'): string {
  if (
    origin === 'internal' &&
    typeof event.metadata.accountId === 'string' &&
    event.metadata.accountId.trim()
  ) {
    return makeSourceRef('mailbox', event.metadata.accountId.trim());
  }
  return makeSourceRef('webhook', event.sourceKey);
}

export interface SourcePauseState {
  sourceRef: string;
  paused: boolean;
  pausedAt: string | null;
  updatedAt: string;
}

export function isSourceNotificationPaused(handle: WebhookHubDbHandle, sourceRef: string): boolean {
  const row = handle.db
    .select({ paused: sourceNotificationStates.paused })
    .from(sourceNotificationStates)
    .where(eq(sourceNotificationStates.sourceRef, sourceRef))
    .get();
  return row?.paused === true;
}

export function listSourceNotificationStates(
  handle: WebhookHubDbHandle,
): Map<string, SourcePauseState> {
  const rows = handle.db.select().from(sourceNotificationStates).all();
  return new Map(
    rows.map((row) => [
      row.sourceRef,
      {
        sourceRef: row.sourceRef,
        paused: row.paused,
        pausedAt: row.pausedAt,
        updatedAt: row.updatedAt,
      },
    ]),
  );
}

export function setSourceNotificationPaused(
  handle: WebhookHubDbHandle,
  sourceRef: string,
  paused: boolean,
  nowMs = Date.now(),
): SourcePauseState {
  const parsed = parseSourceRef(sourceRef);
  if (!parsed) {
    throw new Error(`Invalid sourceRef "${sourceRef}"`);
  }
  const nowIso = new Date(nowMs).toISOString();
  const pausedAt = paused ? nowIso : null;
  handle.db
    .insert(sourceNotificationStates)
    .values({ sourceRef, paused, pausedAt, updatedAt: nowIso })
    .onConflictDoUpdate({
      target: sourceNotificationStates.sourceRef,
      set: { paused, pausedAt, updatedAt: nowIso },
    })
    .run();
  return { sourceRef, paused, pausedAt, updatedAt: nowIso };
}

export interface SourceRuleReference {
  id: string;
  name: string;
  enabled: boolean;
  version: number;
  mode: RoutingMode;
  targetChannelAliases: string[];
  shared: boolean;
  impactedSourceCount: number;
  hasExtraConditions: boolean;
}

export interface SourceNotificationSummary {
  sourceRef: string;
  paused: boolean;
  pausedAt: string | null;
  kind: 'none' | 'simple' | 'complex';
  mode: RoutingMode | null;
  targetChannelAliases: string[];
  ruleId: string | null;
  ruleVersion: number | null;
  rules: SourceRuleReference[];
  activeRuleCount: number;
}

export interface SourceSummaryContext {
  mailboxIds: readonly string[];
  webhooks: ReadonlyArray<{ key: string; sourceType: string }>;
}

export function ruleAppliesToSource(
  rule: RoutingRule,
  parsed: ParsedSourceRef,
  webhookSourceType?: string,
): boolean {
  const { mailboxIds, sourceKeys, sourceTypes } = rule.conditions;
  if (parsed.kind === 'mailbox') {
    if (sourceKeys?.length && !sourceKeys.includes(INTERNAL_MAIL_SOURCE_KEY)) return false;
    if (sourceTypes?.length && !sourceTypes.includes('email')) return false;
    if (mailboxIds?.length) return mailboxIds.includes(parsed.key);
    return true;
  }

  if (mailboxIds?.length) return false;
  if (sourceKeys?.length) return sourceKeys.includes(parsed.key);
  if (sourceTypes?.length && webhookSourceType) {
    return (sourceTypes as string[]).includes(webhookSourceType);
  }
  return !sourceTypes?.length;
}

function countImpactedSources(rule: RoutingRule, context: SourceSummaryContext): number {
  let count = 0;
  for (const id of context.mailboxIds) {
    if (
      ruleAppliesToSource(rule, { raw: makeSourceRef('mailbox', id), kind: 'mailbox', key: id })
    ) {
      count += 1;
    }
  }
  for (const wh of context.webhooks) {
    if (
      ruleAppliesToSource(
        rule,
        { raw: makeSourceRef('webhook', wh.key), kind: 'webhook', key: wh.key },
        wh.sourceType,
      )
    ) {
      count += 1;
    }
  }
  return count;
}

function ruleHasExtraConditions(rule: RoutingRule): boolean {
  const c = rule.conditions;
  return Boolean(
    c.sender ||
    c.title ||
    c.content ||
    hasAiConditions(c) ||
    rule.contentPreset === 'custom' ||
    (c.mailboxIds?.length && c.sourceKeys?.length) ||
    (c.sourceTypes?.length && !c.mailboxIds?.length && !c.sourceKeys?.length),
  );
}

export function summarizeSourceNotifications(
  sourceRef: string,
  allRules: readonly RoutingRule[],
  pauseState: SourcePauseState | undefined,
  context: SourceSummaryContext,
  webhookSourceType?: string,
): SourceNotificationSummary {
  const parsed = parseSourceRef(sourceRef);
  if (!parsed) {
    throw new Error(`Invalid sourceRef "${sourceRef}"`);
  }

  const matched = allRules.filter((rule) => ruleAppliesToSource(rule, parsed, webhookSourceType));
  const refs: SourceRuleReference[] = matched.map((rule) => {
    const impacted = countImpactedSources(rule, context);
    const shared =
      impacted > 1 ||
      (parsed.kind === 'mailbox' && !rule.conditions.mailboxIds?.length) ||
      (rule.conditions.mailboxIds?.length ?? 0) > 1 ||
      (rule.conditions.sourceKeys?.length ?? 0) > 1 ||
      (!(rule.conditions.mailboxIds?.length ?? 0) && !(rule.conditions.sourceKeys?.length ?? 0));
    return {
      id: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      version: rule.version,
      mode: rule.mode,
      targetChannelAliases: rule.targetChannelAliases,
      shared,
      impactedSourceCount: Math.max(impacted, shared ? 2 : 1),
      hasExtraConditions: ruleHasExtraConditions(rule),
    };
  });

  const activeRuleCount = refs.filter((r) => r.enabled).length;
  const paused = pauseState?.paused ?? false;
  const pausedAt = pauseState?.pausedAt ?? null;

  if (refs.length === 0) {
    return {
      sourceRef,
      paused,
      pausedAt,
      kind: 'none',
      mode: null,
      targetChannelAliases: [],
      ruleId: null,
      ruleVersion: null,
      rules: [],
      activeRuleCount: 0,
    };
  }

  if (refs.length === 1 && !refs[0]!.shared && !refs[0]!.hasExtraConditions) {
    const only = refs[0]!;
    return {
      sourceRef,
      paused,
      pausedAt,
      kind: 'simple',
      mode: only.mode,
      targetChannelAliases: only.targetChannelAliases,
      ruleId: only.id,
      ruleVersion: only.version,
      rules: refs,
      activeRuleCount,
    };
  }

  return {
    sourceRef,
    paused,
    pausedAt,
    kind: 'complex',
    mode: null,
    targetChannelAliases: [],
    ruleId: null,
    ruleVersion: null,
    rules: refs,
    activeRuleCount,
  };
}

export interface UpsertSimpleSourceNotificationInput {
  sourceRef: string;
  sourceLabel?: string;
  mode: RoutingMode;
  targetChannelAliases: string[];
  ruleId?: string;
  expectedVersion?: number;
}

export type UpsertSimpleResult =
  | { ok: true; rule: RoutingRule }
  | {
      ok: false;
      status: 400 | 404 | 409;
      code: string;
      error: string;
      currentRule?: RoutingRule;
      readiness?: AiReadinessState;
    };

export function upsertSimpleSourceNotification(
  handle: WebhookHubDbHandle,
  input: UpsertSimpleSourceNotificationInput,
  readiness: AiReadinessState,
  nowMs = Date.now(),
): UpsertSimpleResult {
  const parsedRef = parseSourceRef(input.sourceRef);
  if (!parsedRef) {
    return { ok: false, status: 400, code: 'invalid_source_ref', error: 'Invalid sourceRef' };
  }
  const aliases = Array.from(
    new Set(input.targetChannelAliases.map((a) => a.trim()).filter(Boolean)),
  );
  if (aliases.length === 0) {
    return {
      ok: false,
      status: 400,
      code: 'target_required',
      error: 'Select at least one destination',
    };
  }
  const belongsToSource = (rule: RoutingRule) => {
    const { mailboxIds, sourceKeys } = rule.conditions;
    return (
      !ruleHasExtraConditions(rule) &&
      ruleAppliesToSource(rule, parsedRef) &&
      (parsedRef.kind === 'mailbox' ? mailboxIds?.length === 1 : sourceKeys?.length === 1)
    );
  };
  const targetRule = input.ruleId
    ? findRoutingRuleById(handle, input.ruleId)
    : listRoutingRules(handle).find(belongsToSource);
  if (input.ruleId && !targetRule) {
    return { ok: false, status: 404, code: 'rule_not_found', error: 'Routing rule not found' };
  }
  if (input.ruleId && targetRule && !belongsToSource(targetRule)) {
    return {
      ok: false,
      status: 409,
      code: 'rule_scope_mismatch',
      error: 'This rule cannot be edited from this source',
    };
  }

  if (targetRule) {
    const nextContentPreset =
      input.mode === 'direct'
        ? 'original'
        : targetRule.contentPreset === 'original' || targetRule.contentPreset === 'custom'
          ? 'smart'
          : targetRule.contentPreset;
    const nextAiPolicy = input.mode === 'direct' ? 'skip_fast_path' : 'inherit';
    const aiCheck = validateRuleAiChange(
      targetRule,
      {
        enabled: true,
        mode: input.mode,
        aiPolicy: nextAiPolicy,
        conditions: targetRule.conditions,
        contentPreset: nextContentPreset,
        messageTemplate: targetRule.messageTemplate,
        aiFailureFallback: targetRule.aiFailureFallback,
      },
      { mode: input.mode, contentPreset: nextContentPreset, enabled: true },
      readiness,
    );
    if (!aiCheck.ok) {
      return {
        ok: false,
        status: 409,
        code: aiCheck.code,
        error: aiCheck.error,
        readiness: aiCheck.readiness,
      };
    }
    try {
      const updated = updateRoutingRule(
        handle,
        targetRule.id,
        {
          enabled: true,
          mode: input.mode,
          aiPolicy: nextAiPolicy,
          contentPreset: nextContentPreset,
          targetChannelAliases: aliases,
          ...(input.expectedVersion !== undefined
            ? { expectedVersion: input.expectedVersion }
            : {}),
        },
        nowMs,
      );
      if (!updated) {
        return { ok: false, status: 404, code: 'rule_not_found', error: 'Routing rule not found' };
      }
      return { ok: true, rule: updated };
    } catch (err) {
      if (err instanceof RoutingConflictError) {
        return {
          ok: false,
          status: 409,
          code: 'version_conflict',
          error: err.message,
          currentRule: err.currentRule,
        };
      }
      throw err;
    }
  }

  const sourceName = input.sourceLabel?.trim() || parsedRef.key;
  const suffix = ` · ${ROUTING_MODE_LABELS[input.mode]}`;
  const maxLength = ROUTING_NAME_LIMIT - suffix.length;
  const label =
    sourceName.length > maxLength
      ? `${sourceName.slice(0, maxLength - 1).replace(/[\uD800-\uDBFF]$/, '')}…`
      : sourceName;
  const parsedInput = routingRuleInputSchema.parse({
    name: label + suffix,
    enabled: true,
    mode: input.mode,
    targetChannelAliases: aliases,
    conditions:
      parsedRef.kind === 'mailbox'
        ? { mailboxIds: [parsedRef.key] }
        : { sourceKeys: [parsedRef.key] },
  });
  const aiCheck = validateRuleAiChange(null, parsedInput, null, readiness);
  if (!aiCheck.ok) {
    return {
      ok: false,
      status: 409,
      code: aiCheck.code,
      error: aiCheck.error,
      readiness: aiCheck.readiness,
    };
  }
  const created = createRoutingRule(handle, parsedInput, nowMs);
  return { ok: true, rule: created };
}
