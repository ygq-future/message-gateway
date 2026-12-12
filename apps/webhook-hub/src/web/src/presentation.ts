import type { DiffSegment } from '@mg/ui';
import type { RestoredSpan } from './api';

const PLACEHOLDER_RE = /\{\{[A-Z_]+_[0-9a-f]+\}\}/g;

export function publicHookUrl(key: string): string {
  const origin =
    typeof window === 'undefined'
      ? 'http://127.0.0.1:3000'
      : `${window.location.protocol}//${window.location.hostname}:3000`;
  return `${origin}/hooks/${key}`;
}

/** Highlights every `{{TYPE_digest}}` placeholder inside an AI-safe string. */
export function placeholderSegments(text: string): DiffSegment[] {
  const segments: DiffSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(PLACEHOLDER_RE)) {
    const start = match.index;
    if (start > cursor) segments.push({ text: text.slice(cursor, start), kind: 'plain' });
    segments.push({
      text: match[0],
      kind: 'redacted',
      tag: match[0].slice(2, match[0].indexOf('_')),
    });
    cursor = start + match[0].length;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), kind: 'plain' });
  return segments;
}

/**
 * Aligns a locally restored string with the recorded restore spans so the DiffHighlight view can
 * mark exactly which characters came back from the per-request placeholder vault.
 */
export function restorationSegments(
  restoredText: string,
  spans: ReadonlyArray<RestoredSpan>,
): DiffSegment[] {
  const segments: DiffSegment[] = [];
  let rawCursor = 0;
  let restoredCursor = 0;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    const plainLength = Math.max(0, span.start - rawCursor);
    if (plainLength > 0) {
      segments.push({
        text: restoredText.slice(restoredCursor, restoredCursor + plainLength),
        kind: 'plain',
      });
      restoredCursor += plainLength;
    }
    segments.push({
      text: restoredText.slice(restoredCursor, restoredCursor + span.restoredLength),
      kind: 'restored',
      tag: span.type,
    });
    restoredCursor += span.restoredLength;
    rawCursor = span.end;
  }
  if (restoredCursor < restoredText.length) {
    segments.push({ text: restoredText.slice(restoredCursor), kind: 'plain' });
  }
  return segments;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
