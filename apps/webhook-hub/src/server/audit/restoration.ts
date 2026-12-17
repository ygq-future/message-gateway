import { decryptSecret } from '@mg/shared';
import { and, inArray, isNull, or } from 'drizzle-orm';
import type { WebhookHubDbHandle } from '../db';
import { eventAudits } from '../db/schema';
import { redactionMappings, type RedactionMappingRow } from '../db/redaction-history';
import type { AiPatch } from '../ai/types';
import { findMatchingAuditHit, redactionMappingAad } from './redaction-mappings';
import { auditPreviewFromEvent } from './store';
import type {
  AuditEventSnapshot,
  AuditNormalizedStage,
  AuditRedactionHit,
  AuditRedactionStage,
  AuditRestorationSummary,
  EventAuditListItem,
  EventAuditRecord,
} from './types';

const RESTORABLE_FIELDS: Record<string, true> = {
  title: true,
  content: true,
  'sender.name': true,
  'sender.address': true,
  'sender.platformId': true,
};
const LIST_FIELDS: Record<string, true> = {
  title: true,
  'sender.name': true,
  'sender.address': true,
};
const PLACEHOLDER_TOKEN_RE = /\{\{[A-Z][A-Z0-9_]*_[0-9a-f]{12,}\}\}/g;

type RestorableField = 'title' | 'content' | 'sender.name' | 'sender.address' | 'sender.platformId';
type MappingStatus = 'valid' | 'expired' | 'unavailable';

interface ClassifiedMapping {
  row: RedactionMappingRow;
  status: MappingStatus;
  value?: string;
}

interface RestorationCounts {
  restored: number;
  expired: number;
  unavailable: number;
}

function emptyCounts(): RestorationCounts {
  return { restored: 0, expired: 0, unavailable: 0 };
}

function summarize(counts: RestorationCounts): AuditRestorationSummary {
  const total = counts.restored + counts.expired + counts.unavailable;
  if (total === 0) return { status: 'none', ...counts };
  if (counts.restored === total) return { status: 'complete', ...counts };
  if (counts.restored > 0) return { status: 'partial', ...counts };
  if (counts.expired > 0) return { status: 'expired', ...counts };
  return { status: 'unavailable', ...counts };
}

function countOccurrences(text: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = text.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = text.indexOf(needle, index + needle.length);
  }
  return count;
}

function getEventField(event: AuditEventSnapshot, field: RestorableField): string {
  if (field === 'title') return event.title;
  if (field === 'content') return event.content;
  if (field === 'sender.name') return event.sender.name ?? '';
  if (field === 'sender.address') return event.sender.address ?? '';
  return event.sender.platformId ?? '';
}

function setEventField(event: AuditEventSnapshot, field: RestorableField, value: string): void {
  if (field === 'title') {
    event.title = value;
  } else if (field === 'content') {
    event.content = value;
  } else if (field === 'sender.name') {
    event.sender.name = value;
  } else if (field === 'sender.address') {
    event.sender.address = value;
  } else {
    event.sender.platformId = value;
  }
}

function loadMappingsForAudits(
  handle: WebhookHubDbHandle,
  audits: ReadonlyArray<{ id: string; eventId: string }>,
): Map<string, RedactionMappingRow[]> {
  const result = new Map<string, RedactionMappingRow[]>();
  if (audits.length === 0) return result;
  for (const audit of audits) result.set(audit.id, []);
  const ids = audits.map((audit) => audit.id);
  const eventIds = [...new Set(audits.map((audit) => audit.eventId))];
  const rows = handle.db
    .select()
    .from(redactionMappings)
    .where(
      or(
        inArray(redactionMappings.auditId, ids),
        and(isNull(redactionMappings.auditId), inArray(redactionMappings.eventId, eventIds)),
      ),
    )
    .all();
  for (const row of rows) {
    if (row.auditId !== null) {
      result.get(row.auditId)?.push(row);
      continue;
    }
    for (const audit of audits) {
      if (audit.eventId === row.eventId) result.get(audit.id)?.push(row);
    }
  }
  return result;
}

/**
 * Classifies mappings without decrypting anything whose retention window has closed. Decryption
 * failures degrade to `unavailable` and never surface the underlying value or error text.
 */
function classifyMappings(
  rows: readonly RedactionMappingRow[],
  encryptKey: string,
  nowMs: number,
  fields?: Readonly<Record<string, true>>,
): ClassifiedMapping[] {
  const classified: ClassifiedMapping[] = [];
  for (const row of rows) {
    if (fields && !fields[row.field]) continue;
    if (row.expiresAt <= nowMs) {
      classified.push({ row, status: 'expired' });
      continue;
    }
    try {
      const value = decryptSecret(row.valueEnc, encryptKey, redactionMappingAad(row.id));
      classified.push({ row, status: 'valid', value });
    } catch {
      classified.push({ row, status: 'unavailable' });
    }
  }
  return classified;
}

/**
 * Restores placeholders inside the audit copy of the normalized event. The audit snapshot uses a
 * separate per-request vault from the AI mapping, so hits are paired by field/span/rule and the
 * audit placeholder is replaced with the decrypted mapping value.
 */
function restoreNormalizedEvent(
  event: AuditEventSnapshot,
  hits: readonly AuditRedactionHit[],
  entries: readonly ClassifiedMapping[],
  fields: Readonly<Record<string, true>>,
  counts: RestorationCounts,
): AuditEventSnapshot {
  const restored: AuditEventSnapshot = { ...event, sender: { ...event.sender } };
  const entryByHitPlaceholder = new Map<string, ClassifiedMapping>();
  for (const entry of entries) {
    if (!RESTORABLE_FIELDS[entry.row.field] || !fields[entry.row.field]) continue;
    const hit = findMatchingAuditHit(entry.row, hits)?.hit;
    if (!hit) continue;
    if (!entryByHitPlaceholder.has(hit.placeholder)) {
      entryByHitPlaceholder.set(hit.placeholder, entry);
    }
  }

  const placeholdersByField = new Map<string, Set<string>>();
  for (const hit of hits) {
    if (!RESTORABLE_FIELDS[hit.field] || !fields[hit.field]) continue;
    let placeholders = placeholdersByField.get(hit.field);
    if (!placeholders) {
      placeholders = new Set<string>();
      placeholdersByField.set(hit.field, placeholders);
    }
    placeholders.add(hit.placeholder);
  }

  for (const [field, placeholders] of placeholdersByField) {
    const typedField = field as RestorableField;
    let text = getEventField(restored, typedField);
    let changed = false;
    for (const placeholder of placeholders) {
      const occurrences = countOccurrences(text, placeholder);
      if (occurrences === 0) continue;
      const entry = entryByHitPlaceholder.get(placeholder);
      if (entry?.status === 'valid' && entry.value !== undefined) {
        text = text.split(placeholder).join(entry.value);
        counts.restored += occurrences;
        changed = true;
      } else if (entry?.status === 'expired') {
        counts.expired += occurrences;
      } else {
        counts.unavailable += occurrences;
      }
    }
    if (changed) setEventField(restored, typedField, text);
  }
  return restored;
}

function restoreAiOutput(
  output: AiPatch | undefined,
  entries: readonly ClassifiedMapping[],
  counts: RestorationCounts,
): AiPatch | undefined {
  if (!output) return output;
  const byPlaceholder = new Map<string, ClassifiedMapping>();
  for (const entry of entries) {
    const existing = byPlaceholder.get(entry.row.placeholder);
    if (!existing || (existing.status !== 'valid' && entry.status === 'valid')) {
      byPlaceholder.set(entry.row.placeholder, entry);
    }
  }
  const restoreText = (text: string): string => {
    let restored = text;
    for (const [placeholder, entry] of byPlaceholder) {
      const occurrences = countOccurrences(restored, placeholder);
      if (occurrences === 0) continue;
      if (entry.status === 'valid' && entry.value !== undefined) {
        restored = restored.split(placeholder).join(entry.value);
        counts.restored += occurrences;
      } else if (entry.status === 'expired') {
        counts.expired += occurrences;
      } else {
        counts.unavailable += occurrences;
      }
    }
    // Tokens left behind by pruned/cleared mappings have no row to classify above.
    for (const match of restored.matchAll(PLACEHOLDER_TOKEN_RE)) {
      if (byPlaceholder.has(match[0])) continue;
      counts.unavailable += 1;
    }
    return restored;
  };
  return {
    ...output,
    title: restoreText(output.title),
    summary: restoreText(output.summary),
    reason: restoreText(output.reason),
    keyPoints: output.keyPoints.map(restoreText),
    actions: output.actions.map(restoreText),
    tags: output.tags.map(restoreText),
  };
}

function parseStage<T>(raw: string): T | undefined {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

/**
 * Restores the operator-facing preview columns of one audit list page from its encrypted mappings.
 * The persisted audit row is never modified, and mappings past their retention window are left
 * redacted with an explicit summary for the UI.
 */
export function restoreAuditListItems<T extends EventAuditListItem>(
  handle: WebhookHubDbHandle,
  items: readonly T[],
  encryptKey: string,
  nowMs: number,
): Array<T & { restoration: AuditRestorationSummary }> {
  // Only fetch full audit stages for previews that can contain a vault token.
  const candidates = items.filter(
    (item) =>
      item.subject.includes('{{') ||
      item.senderName?.includes('{{') ||
      item.senderAddress?.includes('{{'),
  );
  if (!candidates.length)
    return items.map((item) => ({ ...item, restoration: summarize(emptyCounts()) }));
  const rows = handle.db
    .select({
      id: eventAudits.id,
      stageNormalizedJson: eventAudits.stageNormalizedJson,
      stageRedactionJson: eventAudits.stageRedactionJson,
    })
    .from(eventAudits)
    .where(
      inArray(
        eventAudits.id,
        candidates.map((item) => item.id),
      ),
    )
    .all();
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const mappingsByAudit = loadMappingsForAudits(handle, candidates);

  return items.map((item) => {
    const row = rowById.get(item.id);
    if (!row) return { ...item, restoration: summarize(emptyCounts()) };
    const normalized = parseStage<AuditNormalizedStage>(row.stageNormalizedJson);
    const redaction = parseStage<AuditRedactionStage>(row.stageRedactionJson);
    if (!normalized || !redaction) return { ...item, restoration: summarize(emptyCounts()) };
    const entries = classifyMappings(
      mappingsByAudit.get(item.id) ?? [],
      encryptKey,
      nowMs,
      LIST_FIELDS,
    );
    const counts = emptyCounts();
    const event = restoreNormalizedEvent(
      normalized.event,
      redaction.hits,
      entries,
      LIST_FIELDS,
      counts,
    );
    return {
      ...item,
      ...auditPreviewFromEvent(event),
      restoration: summarize(counts),
    };
  });
}

/**
 * Restores placeholders in the authenticated detail view: the redacted normalized snapshot, the
 * placeholder-safe AI output and the list-style preview metadata. Stored stages stay redacted and
 * the AI input/dry-run path continues reading the untouched row.
 */
export function restoreAuditDetail(
  handle: WebhookHubDbHandle,
  audit: EventAuditRecord,
  encryptKey: string,
  nowMs: number,
): EventAuditRecord {
  const rows = loadMappingsForAudits(handle, [audit]).get(audit.id) ?? [];
  const entries = classifyMappings(rows, encryptKey, nowMs);
  const counts = emptyCounts();
  const normalizedEvent = restoreNormalizedEvent(
    audit.normalized.event,
    audit.redaction.hits,
    entries,
    RESTORABLE_FIELDS,
    counts,
  );
  const aiOutput = restoreAiOutput(audit.ai.output, entries, counts);
  return {
    ...audit,
    ...auditPreviewFromEvent(normalizedEvent),
    normalized: { ...audit.normalized, event: normalizedEvent },
    ai: { ...audit.ai, ...(aiOutput ? { output: aiOutput } : {}) },
    restoration: summarize(counts),
  };
}
