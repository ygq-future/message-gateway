import { randomUUID } from 'node:crypto';
import { decryptSecret, encryptSecret } from '@mg/shared';
import { and, count, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { WebhookHubDbHandle } from '../db';
import { redactionMappings, type RedactionMappingRow } from '../db/redaction-history';
import type { AiPatch } from '../ai/types';
import type { FieldRedactionReport, PlaceholderType } from '../redaction/types';
import type { AuditAiStage, AuditRedactionHit, EventAuditRecord } from './types';
import type { PlaceholderVault } from '../redaction/placeholder-vault';
import {
  DEFAULT_REDACTION_MAPPING_RETENTION_DAYS,
  REDACTION_MAPPING_RETENTION_OPTIONS,
} from '../../defaults';
import { readSetting, SettingValidationError, writeSetting } from '../settings';

export const REDACTION_MAPPING_RETENTION_SETTING_KEY = 'redaction.mappingRetentionDays';

const DAY_MS = 24 * 60 * 60 * 1000;
const CONTEXT_RADIUS = 32;
const CONTEXT_MAX_CHARS = 160;
const MAX_ROWS_PER_EVENT = 500;

export const RESTORATION_STATUSES = ['not_applied', 'restored', 'corrupted'] as const;
export type RestorationStatus = (typeof RESTORATION_STATUSES)[number];

/** Public projection: never carries the decrypted value, only where to find it. */
export interface RedactionMappingListItem {
  id: string;
  eventId: string;
  auditId: string | null;
  sourceKey: string;
  field: string;
  placeholder: string;
  placeholderType: PlaceholderType;
  ruleId: string;
  ruleKey: string;
  /** Offsets of the hit inside the original field text; the audit copy records the same span. */
  spanStart: number;
  spanEnd: number;
  context: string;
  restorationStatus: RestorationStatus;
  createdAt: number;
  expiresAt: number;
}

export interface RedactionMappingFilter {
  /** Free-text search across event id, audit id, source key, field, rule key, placeholder and context. */
  query?: string;
  eventId?: string;
  auditId?: string;
  sourceKey?: string;
  placeholderType?: PlaceholderType;
  ruleKey?: string;
  restorationStatus?: RestorationStatus;
  /** Epoch milliseconds lower bound (inclusive) on the record time. */
  from?: number;
  /** Epoch milliseconds upper bound (inclusive) on the record time. */
  to?: number;
  limit: number;
  offset: number;
}

export interface RecordRedactionMappingsInput {
  eventId: string;
  sourceKey: string;
  /** Placeholder-safe copies exactly as they cross the AI boundary, keyed by report field. */
  safeTextByField: ReadonlyMap<string, string>;
  reports: readonly FieldRedactionReport[];
  vault: PlaceholderVault;
  encryptKey: string;
  nowMs: number;
}

export function getRedactionMappingRetentionDays(handle: WebhookHubDbHandle): number {
  const value = readSetting(handle, REDACTION_MAPPING_RETENTION_SETTING_KEY);
  if (
    typeof value === 'number' &&
    (REDACTION_MAPPING_RETENTION_OPTIONS as readonly number[]).includes(value)
  ) {
    return value;
  }
  return DEFAULT_REDACTION_MAPPING_RETENTION_DAYS;
}

export function setRedactionMappingRetentionDays(
  handle: WebhookHubDbHandle,
  days: number,
  nowMs = Date.now(),
): number {
  if (!(REDACTION_MAPPING_RETENTION_OPTIONS as readonly number[]).includes(days)) {
    throw new SettingValidationError(
      `Redaction mapping retention must be one of ${REDACTION_MAPPING_RETENTION_OPTIONS.join(', ')} days`,
    );
  }
  writeSetting(handle, REDACTION_MAPPING_RETENTION_SETTING_KEY, days, nowMs);
  // "Keep nothing" is a privacy decision: previously stored originals go with it.
  if (days === 0) clearRedactionMappings(handle);
  return days;
}

export function redactionMappingAad(id: string): string {
  return `webhook-hub:redaction-mapping:${id}`;
}

/**
 * Builds a placeholder-only excerpt around a placeholder. The excerpt is taken from the
 * placeholder-safe copy that crosses the AI boundary, so it can never contain a value this row
 * encrypts; neighbouring placeholders stay readable for context.
 */
function buildContext(safeText: string, placeholder: string): string {
  const index = safeText.indexOf(placeholder);
  if (index === -1) return placeholder;
  const start = Math.max(0, index - CONTEXT_RADIUS);
  const end = Math.min(safeText.length, index + placeholder.length + CONTEXT_RADIUS);
  const clipped = safeText.slice(start, end).replace(/\s+/g, ' ');
  return clipped.length <= CONTEXT_MAX_CHARS ? clipped : clipped.slice(0, CONTEXT_MAX_CHARS);
}

/**
 * Persists one encrypted row per placeholder handed to an external AI node, before the request
 * leaves the box. Retention 0 keeps the feature off: nothing is written and no history exists.
 */
export function recordRedactionMappings(
  handle: WebhookHubDbHandle,
  input: RecordRedactionMappingsInput,
): number {
  const retentionDays = getRedactionMappingRetentionDays(handle);
  if (retentionDays <= 0) return 0;

  const rows: (typeof redactionMappings.$inferInsert)[] = [];
  const expiresAt = input.nowMs + retentionDays * DAY_MS;
  for (const report of input.reports) {
    const safeText = input.safeTextByField.get(report.field) ?? '';
    for (const span of report.spans) {
      if (rows.length >= MAX_ROWS_PER_EVENT) break;
      const value = input.vault.valueFor(span.placeholder);
      if (value === undefined) continue;
      const id = randomUUID();
      rows.push({
        id,
        eventId: input.eventId,
        auditId: null,
        sourceKey: input.sourceKey,
        field: report.field,
        placeholder: span.placeholder,
        placeholderType: span.type,
        ruleId: span.ruleId,
        ruleKey: span.ruleKey,
        spanStart: span.start,
        spanEnd: span.end,
        context: buildContext(safeText, span.placeholder),
        valueEnc: encryptSecret(value, input.encryptKey, redactionMappingAad(id)),
        restorationStatus: 'not_applied',
        createdAt: input.nowMs,
        expiresAt,
      });
    }
  }
  handle.client.transaction(() => {
    handle.db.delete(redactionMappings).where(eq(redactionMappings.eventId, input.eventId)).run();
    if (rows.length) handle.db.insert(redactionMappings).values(rows).run();
  })();
  return rows.length;
}

/**
 * Records the outcome of local restoration for every mapping of one event. `restored` means the
 * placeholder came back intact; `corrupted` means the AI damaged it and the pipeline degraded.
 */
export function markRedactionMappingsRestored(
  handle: WebhookHubDbHandle,
  eventId: string,
  status: Exclude<RestorationStatus, 'not_applied'>,
  patch: AiPatch,
): number {
  const updated = handle.db
    .update(redactionMappings)
    .set({ restorationStatus: status })
    .where(
      and(
        eq(redactionMappings.eventId, eventId),
        eq(redactionMappings.restorationStatus, 'not_applied'),
        status === 'restored'
          ? sql`instr(${outputFields(patch).join('\n')}, ${redactionMappings.placeholder}) > 0`
          : undefined,
      ),
    )
    .returning({ id: redactionMappings.id })
    .all();
  return updated.length;
}

/**
 * Attaches the audit row that recorded this event, so a mapping is reachable from its audit and
 * vice versa. Idempotent and a no-op when the event never produced mappings.
 */
export function linkRedactionMappings(
  handle: WebhookHubDbHandle,
  eventId: string,
  auditId: string,
): number {
  const updated = handle.db
    .update(redactionMappings)
    .set({ auditId })
    .where(and(eq(redactionMappings.eventId, eventId), isNull(redactionMappings.auditId)))
    .returning({ id: redactionMappings.id })
    .all();
  return updated.length;
}

function rowToListItem(row: RedactionMappingRow): RedactionMappingListItem {
  return {
    id: row.id,
    eventId: row.eventId,
    auditId: row.auditId,
    sourceKey: row.sourceKey,
    field: row.field,
    placeholder: row.placeholder,
    placeholderType: row.placeholderType as PlaceholderType,
    ruleId: row.ruleId,
    ruleKey: row.ruleKey,
    spanStart: row.spanStart,
    spanEnd: row.spanEnd,
    context: row.context,
    restorationStatus: row.restorationStatus as RestorationStatus,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
  };
}

function buildFilter(filter: RedactionMappingFilter): SQL | undefined {
  const conditions: SQL[] = [];
  if (filter.eventId) conditions.push(eq(redactionMappings.eventId, filter.eventId));
  if (filter.auditId) conditions.push(eq(redactionMappings.auditId, filter.auditId));
  if (filter.sourceKey) conditions.push(eq(redactionMappings.sourceKey, filter.sourceKey));
  if (filter.placeholderType) {
    conditions.push(eq(redactionMappings.placeholderType, filter.placeholderType));
  }
  if (filter.ruleKey) conditions.push(eq(redactionMappings.ruleKey, filter.ruleKey));
  if (filter.from !== undefined) conditions.push(gte(redactionMappings.createdAt, filter.from));
  if (filter.to !== undefined) conditions.push(lte(redactionMappings.createdAt, filter.to));
  if (filter.restorationStatus) {
    conditions.push(eq(redactionMappings.restorationStatus, filter.restorationStatus));
  }
  const query = filter.query?.trim().toLowerCase();
  if (query) {
    // `instr` keeps operator input literal: `%` and `_` stay characters instead of wildcards.
    const contains = (column: SQLiteColumn) => sql`instr(lower(${column}), ${query}) > 0`;
    const searchable = or(
      contains(redactionMappings.eventId),
      contains(redactionMappings.auditId),
      contains(redactionMappings.sourceKey),
      contains(redactionMappings.field),
      contains(redactionMappings.ruleKey),
      contains(redactionMappings.placeholder),
      contains(redactionMappings.context),
    );
    if (searchable) conditions.push(searchable);
  }
  return conditions.length > 0 ? and(...conditions) : undefined;
}

export function listRedactionMappings(
  handle: WebhookHubDbHandle,
  filter: RedactionMappingFilter,
): { items: RedactionMappingListItem[]; total: number } {
  const where = buildFilter(filter);
  const items = handle.db
    .select()
    .from(redactionMappings)
    .where(where)
    .orderBy(desc(redactionMappings.createdAt), desc(redactionMappings.id))
    .limit(filter.limit)
    .offset(filter.offset)
    .all()
    .map(rowToListItem);
  const totalRow = handle.db.select({ value: count() }).from(redactionMappings).where(where).get();
  return { items, total: Number(totalRow?.value ?? 0) };
}

/**
 * Decrypts one mapping. Callers must be authenticated and must treat the returned value as
 * operator-only material: it is the original secret that was hidden from the AI node.
 */
export function revealRedactionMapping(
  handle: WebhookHubDbHandle,
  id: string,
  encryptKey: string,
): { mapping: RedactionMappingListItem; value: string } | undefined {
  const row = handle.db.select().from(redactionMappings).where(eq(redactionMappings.id, id)).get();
  if (!row) return undefined;
  return {
    mapping: rowToListItem(row),
    value: decryptSecret(row.valueEnc, encryptKey, redactionMappingAad(row.id)),
  };
}

/** Purges every mapping whose retention window closed. Idempotent and safe to run hourly. */
export function pruneRedactionMappings(handle: WebhookHubDbHandle, nowMs: number): number {
  const deleted = handle.db
    .delete(redactionMappings)
    .where(lte(redactionMappings.expiresAt, nowMs))
    .returning({ id: redactionMappings.id })
    .all();
  return deleted.length;
}

/** Removes the given rows; ids that no longer exist are ignored so a stale UI cannot fail. */
export function deleteRedactionMappings(
  handle: WebhookHubDbHandle,
  ids: readonly string[],
): number {
  if (ids.length === 0) return 0;
  const deleted = handle.db
    .delete(redactionMappings)
    .where(inArray(redactionMappings.id, [...ids]))
    .returning({ id: redactionMappings.id })
    .all();
  return deleted.length;
}

/**
 * Deletes every row matching a filter (never just the current page). Returns the real row count.
 */
export function deleteRedactionMappingsByFilter(
  handle: WebhookHubDbHandle,
  filter: Omit<RedactionMappingFilter, 'limit' | 'offset'>,
): number {
  const where = buildFilter({ ...filter, limit: 0, offset: 0 });
  const deleted = handle.db
    .delete(redactionMappings)
    .where(where)
    .returning({ id: redactionMappings.id })
    .all();
  return deleted.length;
}

/** Operator-initiated wipe: removes every stored mapping regardless of its retention window. */
export function clearRedactionMappings(handle: WebhookHubDbHandle): number {
  const deleted = handle.db.delete(redactionMappings).returning({ id: redactionMappings.id }).all();
  return deleted.length;
}

export function countRedactionMappings(handle: WebhookHubDbHandle): number {
  const row = handle.db.select({ value: count() }).from(redactionMappings).get();
  return Number(row?.value ?? 0);
}

const COMPARISON_WINDOW = 240;

export interface RedactionMappingComparison {
  /** Placeholder-safe excerpt the AI node received for this field. */
  safeInput: string;
  /** The audit row's own placeholder for the same hit; a different vault yields a different token. */
  auditPlaceholder: string | null;
  /** Which metadata proved the two records describe one hit. */
  matchedBy: 'span' | 'rule' | 'placeholder' | 'field' | null;
  /** Placeholder-safe AI output for this field, straight from the audit row. */
  rawOutput: string | null;
  /** Restored AI output, present only when the operator explicitly revealed the value. */
  restoredOutput: string | null;
  /** Dispatch outcome recorded for the event; the push body itself is never retained. */
  outboundStatus: string | null;
}

function clipWindow(text: string, index: number): string {
  if (text.length <= COMPARISON_WINDOW) return text;
  const start = Math.max(0, index - COMPARISON_WINDOW / 2);
  return text.slice(start, start + COMPARISON_WINDOW);
}

/**
 * Picks the audit hit that describes the same redaction. Placeholders are per-vault HMAC tokens,
 * so the audit copy never shares them; field + span + rule identify the hit instead, and a
 * placeholder match is only a last resort for rows stored before spans were recorded.
 */
export function findMatchingAuditHit(
  mapping: Pick<
    RedactionMappingListItem,
    'field' | 'ruleKey' | 'placeholder' | 'spanStart' | 'spanEnd'
  >,
  hits: readonly AuditRedactionHit[],
): {
  hit: AuditRedactionHit;
  matchedBy: NonNullable<RedactionMappingComparison['matchedBy']>;
} | null {
  const sameField = hits.filter((hit) => hit.field === mapping.field);
  if (sameField.length === 0) return null;
  const bySpan = sameField.find(
    (hit) =>
      mapping.spanStart >= 0 &&
      hit.start === mapping.spanStart &&
      hit.end === mapping.spanEnd &&
      hit.ruleKey === mapping.ruleKey,
  );
  if (bySpan) return { hit: bySpan, matchedBy: 'span' };
  const exact = sameField.find((hit) => hit.placeholder === mapping.placeholder);
  return exact ? { hit: exact, matchedBy: 'placeholder' } : null;
}

function outputFields(patch: AiPatch): string[] {
  return [
    patch.title,
    patch.summary,
    ...patch.keyPoints,
    ...patch.actions,
    patch.reason,
    ...patch.tags,
  ];
}

function readAiField(patch: AiPatch | undefined, token: string): string | null {
  if (!patch) return null;
  for (const text of outputFields(patch)) {
    const index = text.indexOf(token);
    if (index >= 0) return clipWindow(text, index);
  }
  return null;
}

/**
 * Builds the operator comparison for one mapping: what the AI saw, what it returned (still
 * placeholder-safe) and the push body when retained. Nothing here re-introduces plaintext; the
 * restored variant is only produced when a caller passes the explicitly revealed value.
 */
export function buildRedactionComparison(
  mapping: RedactionMappingListItem,
  audit: EventAuditRecord | null,
  revealedValue?: string,
): RedactionMappingComparison {
  const base: RedactionMappingComparison = {
    safeInput: mapping.context,
    auditPlaceholder: null,
    matchedBy: null,
    rawOutput: null,
    restoredOutput: null,
    outboundStatus: null,
  };
  if (!audit) return base;

  const match = findMatchingAuditHit(mapping, audit.redaction.hits);
  const aiStage: AuditAiStage = audit.ai;
  const rawOutput = readAiField(aiStage.output, mapping.placeholder);
  const outbound = audit.routing.routes.find((route) => route.status === 'dispatched');
  const comparison: RedactionMappingComparison = {
    ...base,
    auditPlaceholder: match?.hit.placeholder ?? null,
    matchedBy: match?.matchedBy ?? null,
    rawOutput,
    outboundStatus: outbound?.status ?? audit.routing.routes[0]?.status ?? null,
  };
  if (revealedValue !== undefined && rawOutput) {
    comparison.restoredOutput = rawOutput.split(mapping.placeholder).join(revealedValue);
  }
  return comparison;
}
