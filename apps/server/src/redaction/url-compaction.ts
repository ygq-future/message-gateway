import { REDACTION_LIMITS } from '@mg/shared/contracts';
import type { DetectedSpan } from './types';

export const URL_COMPACTION_RULE_ID = 'url-compaction';
export const URL_COMPACTION_RULE_KEY = 'url-compaction';
/** Runs at lowest priority so any explicit regex or Guard rule on the exact same range wins. */
const URL_COMPACTION_SORT_ORDER = 1_000_000;
/** Single-character neutral sentinel so window cuts can never split a compacted span. */
const URL_COMPACTION_SENTINEL = '_';

const URL_TOKEN_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#@!$&()*+,;=%]+/gi;
const READABLE_PATH_SLUG_RE = /^[a-z]{2,20}(?:-[a-z0-9]{1,20}){3,}$/;

export interface UrlMatch {
  url: string;
  start: number;
  end: number;
}

export interface CompactedText {
  /** Slimmed text fed to detectors and windowing; identical to the input when nothing compacted. */
  readonly text: string;
  /** Compacted URL tail spans indexed against the original input string. */
  readonly spans: readonly DetectedSpan[];
  /** Index of each compacted span's 1-character sentinel inside `text`. */
  readonly compactedPositions: readonly number[];
  /** Maps every compacted index `0..text.length` to its original UTF-16 offset; undefined when unchanged. */
  readonly origOffsets: Int32Array | undefined;
}

function hasUnbalancedClosingParen(url: string): boolean {
  let balance = 0;
  for (let i = 0; i < url.length; i += 1) {
    const ch = url[i];
    if (ch === '(') balance += 1;
    else if (ch === ')') balance -= 1;
  }
  return balance < 0;
}

function trimTrailingUrlPunctuation(raw: string): string {
  let url = raw;
  while (url.length > 0) {
    if (/[.,;:!?]$/.test(url) || (url.endsWith(')') && hasUnbalancedClosingParen(url))) {
      url = url.slice(0, -1);
      continue;
    }
    break;
  }
  return url;
}

/** Yields every HTTP(S) URL in `text` with trailing prose punctuation stripped. */
export function* scanUrls(text: string): Generator<UrlMatch> {
  if (!text.includes('://')) return;
  for (const match of text.matchAll(URL_TOKEN_RE)) {
    const url = trimTrailingUrlPunctuation(match[0]);
    if (url.length === 0) continue;
    yield { url, start: match.index, end: match.index + url.length };
  }
}

function isReadablePathSlug(segment: string): boolean {
  return (
    segment.length <= REDACTION_LIMITS.urlCompactMaxReadableSlugChars &&
    READABLE_PATH_SLUG_RE.test(segment)
  );
}

function findCompactableTailOffset(url: string): number {
  const schemeSep = url.indexOf('://');
  if (schemeSep === -1) return -1;
  const authorityStart = schemeSep + 3;
  const queryIndex = url.indexOf('?', authorityStart);
  const hashIndex = url.indexOf('#', authorityStart);
  const slashIndex = url.indexOf('/', authorityStart);

  let pathEnd = url.length;
  if (queryIndex !== -1 && queryIndex < pathEnd) pathEnd = queryIndex;
  if (hashIndex !== -1 && hashIndex < pathEnd) pathEnd = hashIndex;

  if (slashIndex !== -1 && slashIndex < pathEnd) {
    let segStart = slashIndex + 1;
    while (segStart < pathEnd) {
      const nextSlash = url.indexOf('/', segStart);
      const segEnd = nextSlash === -1 || nextSlash > pathEnd ? pathEnd : nextSlash;
      const segment = url.slice(segStart, segEnd);
      if (
        segment.length >= REDACTION_LIMITS.urlCompactMinPathSegmentChars &&
        !isReadablePathSlug(segment)
      ) {
        return segStart;
      }
      segStart = segEnd + 1;
    }
  }

  const suffixDelimiter =
    queryIndex !== -1 && (hashIndex === -1 || queryIndex < hashIndex) ? queryIndex : hashIndex;
  if (suffixDelimiter !== -1) {
    const tailStart = suffixDelimiter + 1;
    if (url.length - tailStart >= REDACTION_LIMITS.urlCompactMinQueryChars) {
      return tailStart;
    }
  }

  return -1;
}

/**
 * Identifies verbose URL query/fragment tails and long opaque path tokens so they can be folded
 * into reversible `{{URL_...}}` placeholders before NER inference while keeping the readable
 * `scheme://host/path` prefix intact for AI triage.
 */
export function findUrlCompactionSpans(text: string): DetectedSpan[] {
  const spans: DetectedSpan[] = [];
  for (const match of scanUrls(text)) {
    const offset = findCompactableTailOffset(match.url);
    if (offset === -1) continue;
    const start = match.start + offset;
    const end = match.end;
    spans.push({
      start,
      end,
      type: 'URL',
      value: text.slice(start, end),
      ruleId: URL_COMPACTION_RULE_ID,
      ruleKey: URL_COMPACTION_RULE_KEY,
      sortOrder: URL_COMPACTION_SORT_ORDER,
    });
  }
  return spans;
}

/**
 * Replaces compactable URL tails with a 1-char neutral sentinel and builds a monotonic offset
 * map back to the original UTF-16 indices so downstream detectors and window cuts run on slim
 * text while `PlaceholderVault` protects and restores the exact original string.
 */
export function compactTextUrls(text: string): CompactedText {
  const spans = findUrlCompactionSpans(text);
  if (spans.length === 0) {
    return { text, spans, compactedPositions: [], origOffsets: undefined };
  }

  let removedChars = 0;
  for (const span of spans) {
    removedChars += span.end - span.start - URL_COMPACTION_SENTINEL.length;
  }
  const origOffsets = new Int32Array(text.length - removedChars + 1);
  const compactedPositions: number[] = [];
  const parts: string[] = [];

  let cursor = 0;
  let outPos = 0;
  for (const span of spans) {
    if (span.start > cursor) {
      parts.push(text.slice(cursor, span.start));
      for (let i = cursor; i < span.start; i += 1) {
        origOffsets[outPos] = i;
        outPos += 1;
      }
    }
    compactedPositions.push(outPos);
    origOffsets[outPos] = span.start;
    parts.push(URL_COMPACTION_SENTINEL);
    outPos += URL_COMPACTION_SENTINEL.length;
    cursor = span.end;
  }

  if (cursor < text.length) {
    parts.push(text.slice(cursor));
    for (let i = cursor; i < text.length; i += 1) {
      origOffsets[outPos] = i;
      outPos += 1;
    }
  }
  origOffsets[outPos] = text.length;

  return {
    text: parts.join(''),
    spans,
    compactedPositions,
    origOffsets,
  };
}

/** Projects a span indexed against `CompactedText.text` back into original `text` coordinates. */
export function mapCompactedSpanToOriginal(
  span: DetectedSpan,
  original: string,
  origOffsets: Int32Array,
): DetectedSpan {
  const start = origOffsets[span.start] ?? 0;
  const end = origOffsets[span.end] ?? original.length;
  return {
    ...span,
    start,
    end,
    value: original.slice(start, end),
  };
}
