import { guardEntityByLabel } from '@mg/shared/contracts';

/**
 * AstrLink Guard label decoding.
 *
 * The model emits 21 BIO tags for ten PII entity classes. Decoding is constrained by character
 * offsets (`bio-offset-consistency-v1`): an `I-` tag never continues a span across a character gap,
 * so window and sub-token boundaries cannot silently glue unrelated values together.
 */

export const GUARD_ENTITY_TYPES = [
  'NAME',
  'ADDRESS',
  'ACCOUNT',
  'SECRET',
  'PHONE',
  'EMAIL',
  'DATE',
  'BANK_CARD',
  'IP',
  'URL',
] as const;

export type GuardEntityType = (typeof GUARD_ENTITY_TYPES)[number];

export interface GuardPrediction {
  labelId: number;
  score: number;
  start: number;
  end: number;
}

export interface GuardSpan {
  start: number;
  end: number;
  type: GuardEntityType;
  value: string;
  score: number;
}

export const GUARD_LABELS = [
  'O',
  'B-email',
  'I-email',
  'B-phone',
  'I-phone',
  'B-account',
  'I-account',
  'B-payment_card',
  'I-payment_card',
  'B-ip_address',
  'I-ip_address',
  'B-url',
  'I-url',
  'B-common_secret',
  'I-common_secret',
  'B-private_address',
  'I-private_address',
  'B-private_date',
  'I-private_date',
  'B-private_person',
  'I-private_person',
] as const;

export const GUARD_LABEL_COUNT = GUARD_LABELS.length;

const ENTITY_BY_KIND: Readonly<Record<string, GuardEntityType>> = guardEntityByLabel;

const TRIM_START: Readonly<Record<string, true>> = {
  ' ': true,
  '\t': true,
  '\n': true,
  '\r': true,
  '\u00a0': true,
  '"': true,
  "'": true,
  '`': true,
  '(': true,
  '[': true,
  '{': true,
  '<': true,
  '（': true,
  '【': true,
  '《': true,
  '「': true,
  '『': true,
};
const TRIM_END: Readonly<Record<string, true>> = {
  ' ': true,
  '\t': true,
  '\n': true,
  '\r': true,
  '\u00a0': true,
  '"': true,
  "'": true,
  '`': true,
  ')': true,
  ']': true,
  '}': true,
  '>': true,
  '）': true,
  '】': true,
  '》': true,
  '」': true,
  '』': true,
  '.': true,
  ',': true,
  ';': true,
  ':': true,
  '!': true,
  '?': true,
  '。': true,
  '，': true,
  '、': true,
  '；': true,
  '：': true,
  '！': true,
  '？': true,
  '…': true,
};
const OPENERS: Readonly<Record<string, string>> = {
  ')': '(',
  ']': '[',
  '}': '{',
  '>': '<',
  '）': '（',
  '】': '【',
  '》': '《',
  '」': '「',
  '』': '『',
};

function trimBounds(text: string, start: number, end: number): [number, number] {
  let nextStart = start;
  let nextEnd = end;
  while (nextStart < nextEnd && TRIM_START[text[nextStart] ?? ''] === true) nextStart += 1;
  while (nextEnd > nextStart) {
    const char = text[nextEnd - 1] ?? '';
    if (TRIM_END[char] !== true) break;
    const opener = OPENERS[char];
    if (opener !== undefined) {
      const body = text.slice(nextStart, nextEnd - 1);
      let openCount = 0;
      let closeCount = 0;
      for (const candidate of body) {
        if (candidate === opener) openCount += 1;
        if (candidate === char) closeCount += 1;
      }
      if (openCount > closeCount) break;
    }
    nextEnd -= 1;
  }
  return [nextStart, nextEnd];
}

/**
 * Clean model span boundaries: drop surrounding whitespace/quotes/brackets, keep balanced closing
 * brackets, and remove a port suffix from IP spans (`existing-ip-and-dynamic-url-v1`).
 */
export function cleanGuardSpan(text: string, span: GuardSpan): GuardSpan | null {
  const [start, initialEnd] = trimBounds(text, span.start, span.end);
  let end = initialEnd;
  if (start >= end) return null;
  let value = text.slice(start, end);

  if (span.type === 'IP') {
    const portMatch = /^(.*?(?:\d{1,3}\.){3}\d{1,3}):\d{1,5}$/.exec(value);
    if (portMatch?.[1] !== undefined) {
      value = portMatch[1];
      end = start + value.length;
    }
  }

  if (value.length === 0) return null;
  return { start, end, type: span.type, value, score: span.score };
}

/**
 * Decode per-token argmax labels into scored spans, then drop spans below `threshold`.
 */
export function decodeGuardSpans(
  predictions: readonly GuardPrediction[],
  threshold: number,
  text: string,
): GuardSpan[] {
  const spans: GuardSpan[] = [];
  let current: GuardSpan | null = null;
  const flush = (): void => {
    if (current !== null && current.score >= threshold) {
      const cleaned = cleanGuardSpan(text, current);
      if (cleaned !== null) spans.push(cleaned);
    }
    current = null;
  };

  for (const prediction of predictions) {
    if (prediction.start >= prediction.end) continue;
    const label = GUARD_LABELS[prediction.labelId];
    if (label === undefined) continue;
    if (label === 'O') {
      flush();
      continue;
    }
    const dash = label.indexOf('-');
    const tag = label.slice(0, dash);
    const kind = label.slice(dash + 1);
    const type = ENTITY_BY_KIND[kind];
    if (type === undefined) {
      flush();
      continue;
    }
    const gap = current === null ? '' : text.slice(current.end, prediction.start);
    const startsNew =
      tag === 'B' ||
      current === null ||
      current.type !== type ||
      prediction.start < current.start ||
      (prediction.start > current.end && !/^\s*$/u.test(gap));
    if (startsNew) {
      flush();
      current = {
        start: prediction.start,
        end: prediction.end,
        type,
        value: '',
        score: prediction.score,
      };
      continue;
    }
    if (current === null) continue;
    current.end = Math.max(current.end, prediction.end);
    current.score = Math.min(current.score, prediction.score);
  }
  flush();
  return resolveGuardSpans(spans);
}

/**
 * Merge duplicate/partial spans produced by overlapping windows, then drop cross-type overlaps.
 */
export function resolveGuardSpans(spans: readonly GuardSpan[]): GuardSpan[] {
  const ordered = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: GuardSpan[] = [];
  for (const span of ordered) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.type === span.type && span.start <= last.end) {
      last.end = Math.max(last.end, span.end);
      last.value = '';
      last.score = Math.max(last.score, span.score);
      continue;
    }
    merged.push({ ...span });
  }

  const resolved: GuardSpan[] = [];
  let lastEnd = -1;
  for (const span of merged) {
    if (span.start < lastEnd) continue;
    resolved.push(span);
    lastEnd = span.end;
  }
  return resolved;
}
