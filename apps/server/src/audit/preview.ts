import { AUDIT_PREVIEW_LIMITS } from '@mg/shared/contracts';
import type { AuditEventSnapshot } from './types';

/**
 * Collapses control characters and whitespace, then truncates untrusted display text so audit
 * list metadata stays single-line and bounded regardless of the original payload.
 */
export function sanitizeAuditPreviewText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  let cleaned = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    cleaned += code < 0x20 || code === 0x7f ? ' ' : char;
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim();
  const chars = Array.from(normalized);
  if (chars.length <= maxChars) return normalized;
  return `${chars
    .slice(0, maxChars - 1)
    .join('')
    .trimEnd()}…`;
}

export function nullablePreviewText(value: unknown, maxChars: number): string | null {
  const text = sanitizeAuditPreviewText(value, maxChars);
  return text.length > 0 ? text : null;
}

export interface AuditListPreview {
  subject: string;
  senderName: string | null;
  senderAddress: string | null;
  recipientName: string | null;
  recipientAddress: string | null;
  sourceMailbox: string | null;
  sourceMailboxAddress: string | null;
  sourceFolder: string | null;
  sourceAccountId: string | null;
}

export function previewFromRaw(raw: {
  subject: string | null;
  senderName: string | null;
  senderAddress: string | null;
  recipientName: string | null;
  recipientAddress: string | null;
  sourceMailbox: string | null;
  sourceMailboxAddress: string | null;
  sourceFolder: string | null;
  sourceAccountId: string | null;
}): AuditListPreview {
  return {
    subject: sanitizeAuditPreviewText(raw.subject, AUDIT_PREVIEW_LIMITS.subjectChars),
    senderName: nullablePreviewText(raw.senderName, AUDIT_PREVIEW_LIMITS.senderNameChars),
    senderAddress: nullablePreviewText(raw.senderAddress, AUDIT_PREVIEW_LIMITS.senderAddressChars),
    recipientName: nullablePreviewText(raw.recipientName, AUDIT_PREVIEW_LIMITS.recipientNameChars),
    recipientAddress: nullablePreviewText(
      raw.recipientAddress,
      AUDIT_PREVIEW_LIMITS.recipientAddressChars,
    ),
    sourceMailbox: nullablePreviewText(raw.sourceMailbox, AUDIT_PREVIEW_LIMITS.sourceMailboxChars),
    sourceMailboxAddress: nullablePreviewText(
      raw.sourceMailboxAddress,
      AUDIT_PREVIEW_LIMITS.sourceMailboxAddressChars,
    ),
    sourceFolder: nullablePreviewText(raw.sourceFolder, AUDIT_PREVIEW_LIMITS.sourceFolderChars),
    sourceAccountId: nullablePreviewText(
      raw.sourceAccountId,
      AUDIT_PREVIEW_LIMITS.sourceMailboxChars,
    ),
  };
}

function metadataString(metadata: Record<string, unknown> | undefined, key: string): string | null {
  const value = metadata?.[key];
  return typeof value === 'string' ? value : null;
}

export function auditPreviewFromEvent(
  event: Partial<AuditEventSnapshot> | undefined,
): AuditListPreview {
  const metadata = event?.metadata;
  return previewFromRaw({
    subject: event?.title ?? null,
    senderName: event?.sender?.name ?? null,
    senderAddress: event?.sender?.address ?? null,
    recipientName: metadataString(metadata, 'recipientName'),
    recipientAddress: metadataString(metadata, 'recipientAddress'),
    sourceMailbox: metadataString(metadata, 'accountName'),
    sourceMailboxAddress: metadataString(metadata, 'accountAddress'),
    sourceFolder: metadataString(metadata, 'folder'),
    sourceAccountId: metadataString(metadata, 'accountId'),
  });
}
