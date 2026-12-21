import type { CanonicalEvent } from '@mg/shared';
import type { FieldRedactionReport } from '../redaction/types';
import {
  AUDIT_HEADER_MAX_ENTRIES,
  AUDIT_HEADER_VALUE_MAX_CHARS,
  AUDIT_MAX_REDACTION_HITS,
  AUDIT_METADATA_MAX_DEPTH,
  AUDIT_METADATA_MAX_ITEMS,
  AUDIT_METADATA_MAX_STRING_CHARS,
  AUDIT_TEXT_MAX_CHARS,
} from '@mg/shared/contracts';
import type { AuditEventSnapshot, AuditRedactionHit } from './types';

const SENSITIVE_KEY_RE =
  /(authorization|cookie|token|secret|api[-_]?key|password|signature|session)/i;

/** Masks credential-like inbound headers and bounds the persisted metadata. */
export function sanitizeAuditHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  const sanitized: Record<string, string> = {};
  if (!headers) return sanitized;
  let count = 0;
  for (const [name, value] of Object.entries(headers)) {
    if (count >= AUDIT_HEADER_MAX_ENTRIES) break;
    count += 1;
    const key = name.toLowerCase();
    sanitized[key] = SENSITIVE_KEY_RE.test(key)
      ? '[redacted]'
      : String(value).slice(0, AUDIT_HEADER_VALUE_MAX_CHARS);
  }
  return sanitized;
}

function clipText(value: string): string {
  return value.length <= AUDIT_TEXT_MAX_CHARS ? value : value.slice(0, AUDIT_TEXT_MAX_CHARS);
}

function auditMetadata(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.slice(0, AUDIT_METADATA_MAX_STRING_CHARS);
  if (typeof value !== 'object' || value === null) return value;
  if (depth >= AUDIT_METADATA_MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value))
    return value.slice(0, AUDIT_METADATA_MAX_ITEMS).map((entry) => auditMetadata(entry, depth + 1));
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value).slice(0, AUDIT_METADATA_MAX_ITEMS)) {
    output[key] = SENSITIVE_KEY_RE.test(key) ? '[redacted]' : auditMetadata(entry, depth + 1);
  }
  return output;
}

export function auditSnapshot(event: CanonicalEvent): AuditEventSnapshot {
  const { eventId, idempotencyKey, sourceType, sourceKey, occurredAt, receivedAt, sender } = event;
  return {
    eventId,
    idempotencyKey,
    sourceType,
    sourceKey,
    occurredAt,
    receivedAt,
    sender: {
      name: sender.name && clipText(sender.name),
      address: sender.address && clipText(sender.address),
      platformId: sender.platformId && clipText(sender.platformId),
    },
    title: clipText(event.title),
    content: clipText(event.content),
    tags: event.tags.slice(0, 50).map(clipText),
    metadata: auditMetadata(event.metadata) as Record<string, unknown>,
  };
}

export function summarizeRedactionHits(reports: readonly FieldRedactionReport[] = []) {
  const hits: AuditRedactionHit[] = [];
  for (const { field, spans } of reports) {
    for (const span of spans) {
      if (hits.length >= AUDIT_MAX_REDACTION_HITS) break;
      hits.push({ field, ...span });
    }
  }
  const byType: Record<string, number> = {};
  const byField: Record<string, number> = {};
  for (const hit of hits) {
    byType[hit.type] = (byType[hit.type] ?? 0) + 1;
    byField[hit.field] = (byField[hit.field] ?? 0) + 1;
  }
  return { totalHits: hits.length, byType, byField, hits };
}
