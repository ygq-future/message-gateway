import type { CanonicalEvent } from '@mg/shared';
import { PlaceholderVault } from '../redaction/placeholder-vault';
import type { SyncRedactionDetector } from '../redaction/types';
import {
  AUDIT_HEADER_MAX_ENTRIES,
  AUDIT_HEADER_VALUE_MAX_CHARS,
  AUDIT_MAX_REDACTION_HITS,
  AUDIT_METADATA_MAX_DEPTH,
  AUDIT_METADATA_MAX_ITEMS,
  AUDIT_METADATA_MAX_STRING_CHARS,
  AUDIT_TEXT_MAX_CHARS,
} from '../../defaults';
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

function redactText(
  value: string,
  field: string,
  detector: SyncRedactionDetector,
  vault: PlaceholderVault,
  hits: AuditRedactionHit[],
): string {
  const text = clipText(value);
  const protectedValue = vault.protect(text, detector.detect(text));
  if (hits.length < AUDIT_MAX_REDACTION_HITS) {
    for (const span of protectedValue.spans) {
      hits.push({ field, ...span });
    }
  }
  return protectedValue.text;
}

function redactMetadataValue(
  value: unknown,
  field: string,
  detector: SyncRedactionDetector,
  vault: PlaceholderVault,
  hits: AuditRedactionHit[],
  depth: number,
): unknown {
  if (typeof value === 'string') {
    return redactText(
      value.slice(0, AUDIT_METADATA_MAX_STRING_CHARS),
      field,
      detector,
      vault,
      hits,
    );
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (depth >= AUDIT_METADATA_MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value)) {
    return value
      .slice(0, AUDIT_METADATA_MAX_ITEMS)
      .map((entry, index) =>
        redactMetadataValue(entry, `${field}[${index}]`, detector, vault, hits, depth + 1),
      );
  }
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value).slice(0, AUDIT_METADATA_MAX_ITEMS)) {
      const childField = `${field}.${key}`;
      output[key] = SENSITIVE_KEY_RE.test(key)
        ? '[redacted]'
        : redactMetadataValue(entry, childField, detector, vault, hits, depth + 1);
    }
    return output;
  }
  if (typeof value === 'bigint') return value.toString();
  return '';
}

/**
 * Produces the audit copy of a normalized event: every free-text field and metadata value is
 * replaced with HMAC placeholders. The vault is destroyed before returning, so no restoration map
 * survives the call and the persisted row holds no raw secrets.
 */
export function redactEventForAudit(
  event: CanonicalEvent,
  detector: SyncRedactionDetector,
): { event: AuditEventSnapshot; hits: AuditRedactionHit[] } {
  const vault = new PlaceholderVault();
  const hits: AuditRedactionHit[] = [];
  try {
    const sender: AuditEventSnapshot['sender'] = {};
    if (event.sender.name !== undefined) {
      sender.name = redactText(event.sender.name, 'sender.name', detector, vault, hits);
    }
    if (event.sender.address !== undefined) {
      sender.address = redactText(event.sender.address, 'sender.address', detector, vault, hits);
    }
    if (event.sender.platformId !== undefined) {
      sender.platformId = redactText(
        event.sender.platformId,
        'sender.platformId',
        detector,
        vault,
        hits,
      );
    }

    const metadata = redactMetadataValue(
      event.metadata,
      'metadata',
      detector,
      vault,
      hits,
      0,
    ) as Record<string, unknown>;

    return {
      event: {
        eventId: event.eventId,
        idempotencyKey: event.idempotencyKey,
        sourceType: event.sourceType,
        sourceKey: event.sourceKey,
        occurredAt: event.occurredAt,
        receivedAt: event.receivedAt,
        sender,
        title: redactText(event.title, 'title', detector, vault, hits),
        content: redactText(event.content, 'content', detector, vault, hits),
        tags: event.tags
          .slice(0, 50)
          .map((tag, index) => redactText(tag, `tags[${index}]`, detector, vault, hits)),
        metadata,
      },
      hits,
    };
  } finally {
    vault.destroy();
  }
}

export function summarizeRedactionHits(hits: readonly AuditRedactionHit[]) {
  const byType: Record<string, number> = {};
  const byField: Record<string, number> = {};
  for (const hit of hits) {
    byType[hit.type] = (byType[hit.type] ?? 0) + 1;
    byField[hit.field] = (byField[hit.field] ?? 0) + 1;
  }
  return { totalHits: hits.length, byType, byField };
}
