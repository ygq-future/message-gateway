import type { DiffSegment } from '@mg/ui';
import type { AiPatch, AuditRecord, AuditSpanHit } from '../../api';
import { placeholderSegments } from '../../shared/presentation';

const REDACTION_FIELDS = [
  'title',
  'content',
  'sender.name',
  'sender.address',
  'sender.platformId',
] as const;

type RedactionField = (typeof REDACTION_FIELDS)[number];

function redactionFieldText(
  event: AuditRecord['normalized']['event'],
  field: RedactionField,
): string {
  if (field === 'title') return event.title;
  if (field === 'content') return event.content;
  if (field === 'sender.name') return event.sender.name ?? '';
  if (field === 'sender.address') return event.sender.address ?? '';
  return event.sender.platformId ?? '';
}

/**
 * Places each recorded hit at its original span: placeholder tokens while masked, the original
 * text (highlighted as restored) only after an explicit reveal. Masked output never falls back
 * to raw text when a hit is invalid or overlaps another, so a malformed span cannot leak a value.
 */
export function auditRedactionSegments(
  text: string,
  hits: ReadonlyArray<AuditSpanHit>,
  revealed: boolean,
): DiffSegment[] {
  if (text.length === 0) return [];
  if (hits.length === 0) return [{ text, kind: 'plain' }];
  // Legacy audit snapshots may already store placeholder tokens; never slice them again.
  if (hits.some((hit) => hit.placeholder.length > 0 && text.includes(hit.placeholder))) {
    return placeholderSegments(text);
  }
  const sorted = [...hits].sort((a, b) => a.start - b.start || a.end - b.end);
  const segments: DiffSegment[] = [];
  let cursor = 0;
  let safe = true;
  for (const hit of sorted) {
    if (hit.start < 0 || hit.end <= hit.start) {
      safe = false;
      break;
    }
    if (hit.start >= text.length) continue;
    if (hit.start < cursor) {
      safe = false;
      break;
    }
    const end = Math.min(hit.end, text.length);
    if (hit.start > cursor) segments.push({ text: text.slice(cursor, hit.start), kind: 'plain' });
    segments.push(
      revealed
        ? { text: text.slice(hit.start, end), kind: 'restored', tag: hit.type }
        : { text: hit.placeholder, kind: 'redacted', tag: hit.type },
    );
    cursor = end;
    if (hit.end > text.length) break;
  }
  if (!safe) {
    // A revealed view is an explicit operator action; a masked view must drop the raw text.
    return revealed
      ? [{ text, kind: 'plain' }]
      : sorted.map((hit) => ({ text: hit.placeholder, kind: 'redacted', tag: hit.type }));
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), kind: 'plain' });
  return segments;
}

function auditValueMask(event: AuditRecord['normalized']['event'], hits: readonly AuditSpanHit[]) {
  const replacements: Array<{ value: string; placeholder: string }> = [];
  const seen = new Set<string>();
  for (const hit of hits) {
    const value = hitOriginalValue(event, hit);
    if (!value) return null;
    if (seen.has(value)) continue;
    seen.add(value);
    replacements.push({ value, placeholder: hit.placeholder });
  }

  replacements.sort((a, b) => b.value.length - a.value.length);
  return (value: string): string => {
    let next = value;
    for (const replacement of replacements) {
      if (next.includes(replacement.value)) {
        next = next.replaceAll(replacement.value, () => replacement.placeholder);
      }
    }
    return next;
  };
}

function maskMetadata(value: unknown, mask: (text: string) => string): unknown {
  if (typeof value === 'string') return mask(value);
  if (Array.isArray(value)) return value.map((item) => maskMetadata(item, mask));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, maskMetadata(item, mask)]),
    );
  return value;
}

export function maskedEnvelope(audit: AuditRecord) {
  const mask = auditValueMask(audit.normalized.event, audit.redaction.hits) ?? (() => '…');
  const safe = (value: string | null) => (value ? mask(value) : value);
  return {
    status: audit.status,
    sourceFolder: safe(audit.sourceFolder),
    subject: mask(audit.subject),
    senderName: safe(audit.senderName),
    senderAddress: safe(audit.senderAddress),
    recipientName: safe(audit.recipientName),
    recipientAddress: safe(audit.recipientAddress),
    sourceMailbox: safe(audit.sourceMailbox),
    sourceMailboxAddress: safe(audit.sourceMailboxAddress),
  };
}

function maskedFieldText(text: string, hits: ReadonlyArray<AuditSpanHit>): string {
  return auditRedactionSegments(text, hits, false)
    .map((segment) => segment.text)
    .join('');
}

/** Masks the normalized snapshot with the same spans highlighted in the normalized event JSON. */
export function maskAuditEvent(
  event: AuditRecord['normalized']['event'],
  hits: ReadonlyArray<AuditSpanHit>,
): AuditRecord['normalized']['event'] {
  if (hits.length === 0) return event;
  const sender = { ...event.sender };
  const masked: AuditRecord['normalized']['event'] = { ...event, sender };
  for (const field of REDACTION_FIELDS) {
    const fieldHits = hits.filter((hit) => hit.field === field);
    const text = redactionFieldText(event, field);
    if (fieldHits.length === 0 || text.length === 0) continue;
    const value = maskedFieldText(text, fieldHits);
    if (field === 'title') masked.title = value;
    else if (field === 'content') masked.content = value;
    else if (field === 'sender.name') sender.name = value;
    else if (field === 'sender.address') sender.address = value;
    else sender.platformId = value;
  }
  const mask = auditValueMask(event, hits);
  masked.metadata = mask
    ? Object.fromEntries(
        Object.entries(event.metadata).map(([key, item]) => [key, maskMetadata(item, mask)]),
      )
    : {};
  return masked;
}

function hitOriginalValue(
  event: AuditRecord['normalized']['event'],
  hit: AuditSpanHit,
): string | null {
  const field = REDACTION_FIELDS.find((candidate) => candidate === hit.field);
  if (!field) return null;
  const text = redactionFieldText(event, field);
  if (text.length === 0) return null;
  if (hit.placeholder.length > 0 && text.includes(hit.placeholder)) return null;
  if (hit.start < 0 || hit.end <= hit.start || hit.end > text.length) return null;
  const value = text.slice(hit.start, hit.end);
  return value.length > 0 ? value : null;
}

/** Use the recorded placeholders as anchors so equal text elsewhere in the JSON stays unmarked. */
export function auditEventJson(
  event: AuditRecord['normalized']['event'],
  hits: ReadonlyArray<AuditSpanHit>,
  revealed: boolean,
): { code: string; segments: DiffSegment[] } {
  const masked = JSON.stringify(maskAuditEvent(event, hits), null, 2);
  const code = revealed && hits.length ? JSON.stringify(event, null, 2) : masked;
  const plain: DiffSegment = { text: code, kind: 'plain' };
  if (!hits.length) return { code, segments: [plain] };
  const byToken = new Map(hits.map((hit) => [hit.placeholder, hit]));
  const segments: DiffSegment[] = [];
  let cursor = 0;
  for (const match of masked.matchAll(/\{\{[^{}"]+\}\}/g)) {
    const hit = byToken.get(match[0]);
    if (!hit) continue;
    const value = revealed ? hitOriginalValue(event, hit) : null;
    const text = value === null ? hit.placeholder : JSON.stringify(value).slice(1, -1);
    if (match.index > cursor)
      segments.push({ text: masked.slice(cursor, match.index), kind: 'plain' });
    segments.push({ text, kind: value === null ? 'redacted' : 'restored', tag: hit.type });
    cursor = match.index + match[0].length;
  }
  if (cursor < masked.length) segments.push({ text: masked.slice(cursor), kind: 'plain' });
  // Clipped snapshots may lack complete spans. The displayed text must always match the copy action.
  if (revealed && segments.map((segment) => segment.text).join('') !== code)
    return { code, segments: [plain] };
  return { code, segments };
}

/**
 * Replaces restored values that came back from redacted spans in the visible AI output. Returns
 * null when a recorded span cannot be resolved safely, so callers hide the output instead of
 * risking an unmasked value in masked mode.
 */
export function maskAiOutput(
  output: AiPatch | undefined,
  event: AuditRecord['normalized']['event'],
  hits: ReadonlyArray<AuditSpanHit>,
): AiPatch | null | undefined {
  if (!output || hits.length === 0) return output;
  const mask = auditValueMask(event, hits);
  if (!mask) return null;
  return {
    ...output,
    title: mask(output.title),
    summary: mask(output.summary),
    reason: mask(output.reason),
    keyPoints: output.keyPoints.map(mask),
    actions: output.actions.map(mask),
    tags: output.tags.map(mask),
  };
}
