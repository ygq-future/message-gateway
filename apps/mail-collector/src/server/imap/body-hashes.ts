import { createHash } from 'node:crypto';
import type { MailBodyHashes } from '@mg/shared';

/**
 * Fingerprints are computed from the full decoded body, before the collector truncates the
 * display content. `exact` hashes the decoded text as-is; `normalized` hashes a whitespace-
 * normalized form. The `*Unquoted` variants additionally drop recognized forwarded header
 * blocks so the same body forwarded by different mailboxes can be matched.
 */
export function sha256BodyDigest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Collapses whitespace, normalizes line endings and blank runs, then trims. */
export function normalizeMailBody(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const FORWARD_MARKERS: readonly RegExp[] = [
  /^-{2,}\s*forwarded message\s*-{2,}$/i,
  /^-{2,}\s*forwarded mail\s*-{2,}$/i,
  /^-{2,}\s*original message\s*-{2,}$/i,
  /^begin forwarded message:?$/i,
  /^-{2,}\s*原始邮件\s*-{2,}$/,
  /^-{2,}\s*转发邮件\s*-{2,}$/,
  /^-{2,}\s*转发的邮件\s*-{2,}$/,
  /^以下为转发内容[:：]?$/,
  /^转发邮件[:：]?$/,
  /^转发的邮件[:：]?$/,
];

const FORWARD_HEADER_LABEL = /^(?:from|sent|date|to|cc|bcc|subject|reply-to|attachments?)\s*[:：]/i;
const FORWARD_HEADER_LABEL_ZH = /^(?:发件人|发送时间|日期|收件人|抄送|密送|主题|附件)\s*[:：]/;

function isForwardMarker(line: string): boolean {
  const trimmed = line.trim();
  return FORWARD_MARKERS.some((pattern) => pattern.test(trimmed));
}

function isForwardHeaderLine(line: string): boolean {
  const trimmed = line.trim();
  return FORWARD_HEADER_LABEL.test(trimmed) || FORWARD_HEADER_LABEL_ZH.test(trimmed);
}

/**
 * Returns the index just past a recognized forwarded header block (marker + header lines and
 * the blank separator), or `null` when the marker is not followed by recognizable headers.
 */
function forwardedHeaderEnd(lines: readonly string[], markerIndex: number): number | null {
  let index = markerIndex + 1;
  let headerCount = 0;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (line.trim().length === 0) {
      if (headerCount > 0) return index + 1;
      if (index === markerIndex + 1) {
        index += 1;
        continue;
      }
      return null;
    }
    if (isForwardHeaderLine(line)) {
      headerCount += 1;
      index += 1;
      continue;
    }
    if (headerCount > 0 && /^[ \t]/.test(line)) {
      index += 1;
      continue;
    }
    break;
  }
  return headerCount > 0 ? index : null;
}

/**
 * Removes only recognized forwarded header blocks (English and Chinese markers followed by
 * header fields). Ordinary reply quotes are left untouched. Returns the input when nothing
 * recognized is found.
 */
export function stripForwardedHeaderBlocks(text: string): string {
  if (text.length === 0) return text;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const kept: string[] = [];
  let index = 0;
  let stripped = false;
  while (index < lines.length) {
    if (isForwardMarker(lines[index] ?? '')) {
      const end = forwardedHeaderEnd(lines, index);
      if (end !== null) {
        index = end;
        stripped = true;
        continue;
      }
    }
    kept.push(lines[index] ?? '');
    index += 1;
  }
  return stripped ? kept.join('\n') : text;
}

/**
 * Builds all fingerprints for a decoded body. Empty bodies produce no hashes (so attachment-only
 * mail is not deduplicated), and empty transforms omit their keys. When no forwarded block is
 * recognized the unquoted keys reuse the plain digests instead of hashing twice.
 */
export function computeMailBodyHashes(text: string): MailBodyHashes {
  if (text.trim().length === 0) return {};

  const hashes: MailBodyHashes = { exact: sha256BodyDigest(text) };
  const normalized = normalizeMailBody(text);
  if (normalized.length > 0) hashes.normalized = sha256BodyDigest(normalized);

  const unquoted = stripForwardedHeaderBlocks(text);
  if (unquoted === text) {
    if (hashes.exact) hashes.exactUnquoted = hashes.exact;
    if (hashes.normalized) hashes.normalizedUnquoted = hashes.normalized;
    return hashes;
  }

  if (unquoted.trim().length > 0) {
    hashes.exactUnquoted = sha256BodyDigest(unquoted);
    const normalizedUnquoted = normalizeMailBody(unquoted);
    if (normalizedUnquoted.length > 0) {
      hashes.normalizedUnquoted = sha256BodyDigest(normalizedUnquoted);
    }
  }
  return hashes;
}
