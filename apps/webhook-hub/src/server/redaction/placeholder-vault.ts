import { createHmac, randomBytes } from 'node:crypto';
import { resolveDetectedSpans } from './regex-detector';
import type { DetectedSpan, PlaceholderType, RedactionSpanReport } from './types';

const DIGEST_LENGTH_STEPS = [12, 16, 24, 32, 64] as const;

export interface RestoreResult {
  text: string;
  restoredCount: number;
  /** Placeholder-like tokens the AI corrupted or invented; the caller must fall back to the original. */
  corrupted: string[];
}

/** Location of a restored placeholder in the pre-restoration text; never carries the raw value. */
export interface RestoredSpan {
  start: number;
  end: number;
  placeholder: string;
  type: PlaceholderType;
  restoredLength: number;
}

export interface RestoreDetailedResult extends RestoreResult {
  spans: RestoredSpan[];
}

export interface ProtectResult {
  text: string;
  spans: RedactionSpanReport[];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Per-request reversible placeholder vault.
 *
 * Every placeholder is `{{TYPE_<hex>}}` where the hex digest is
 * `HMAC-SHA256(ephemeral request key, "<type>\0<raw value>")`. Identical values map to the same
 * placeholder within a request, low-entropy secrets stay unenumerable offline, and the key plus
 * value maps are destroyed with the request.
 */
export class PlaceholderVault {
  private readonly key: Buffer;
  private readonly valueByPlaceholder = new Map<string, string>();
  private readonly placeholderByValue = new Map<string, string>();
  private readonly typeByPlaceholder = new Map<string, PlaceholderType>();
  private destroyed = false;

  constructor() {
    this.key = randomBytes(32);
  }

  get size(): number {
    return this.valueByPlaceholder.size;
  }

  private assertActive(): void {
    if (this.destroyed) {
      throw new Error('Placeholder vault has been destroyed');
    }
  }

  private placeholderFor(type: PlaceholderType, value: string): string {
    this.assertActive();
    const cacheKey = `${type}\u0000${value}`;
    const cached = this.placeholderByValue.get(cacheKey);
    if (cached !== undefined) return cached;

    const digest = createHmac('sha256', this.key).update(cacheKey, 'utf8').digest('hex');
    let candidate: string | undefined;
    for (const length of DIGEST_LENGTH_STEPS) {
      if (length > digest.length) continue;
      const placeholder = `{{${type}_${digest.slice(0, length)}}}`;
      const existing = this.valueByPlaceholder.get(placeholder);
      if (existing !== undefined && existing !== value) continue;
      candidate = placeholder;
      break;
    }
    if (candidate === undefined) {
      throw new Error('Failed to derive a unique placeholder digest');
    }

    this.placeholderByValue.set(cacheKey, candidate);
    this.valueByPlaceholder.set(candidate, value);
    this.typeByPlaceholder.set(candidate, type);
    return candidate;
  }

  protect(text: string, spans: readonly DetectedSpan[]): ProtectResult {
    this.assertActive();
    const resolved = resolveDetectedSpans(spans);
    const reports: RedactionSpanReport[] = [];
    let cursor = 0;
    let output = '';

    for (const span of resolved) {
      output += text.slice(cursor, span.start);
      const placeholder = this.placeholderFor(span.type, span.value);
      output += placeholder;
      reports.push({
        start: span.start,
        end: span.end,
        type: span.type,
        placeholder,
        ruleId: span.ruleId,
        ruleKey: span.ruleKey,
      });
      cursor = span.end;
    }
    output += text.slice(cursor);

    return { text: output, spans: reports };
  }

  restore(text: string): RestoreResult {
    const detailed = this.restoreDetailed(text);
    return {
      text: detailed.text,
      restoredCount: detailed.restoredCount,
      corrupted: detailed.corrupted,
    };
  }

  /**
   * Restores placeholders and reports where each replacement happened. Span coordinates refer to
   * the input text and contain only placeholder/type metadata, never the restored raw value.
   */
  restoreDetailed(text: string): RestoreDetailedResult {
    this.assertActive();
    let restoredCount = 0;
    const spans: RestoredSpan[] = [];
    let restored = text;

    if (this.valueByPlaceholder.size > 0) {
      const pattern = new RegExp(
        [...this.valueByPlaceholder.keys()]
          .sort((a, b) => b.length - a.length)
          .map(escapeRegExp)
          .join('|'),
        'g',
      );
      let cursor = 0;
      let output = '';
      for (const match of text.matchAll(pattern)) {
        const placeholder = match[0];
        const value = this.valueByPlaceholder.get(placeholder);
        const index = match.index;
        if (value === undefined || index === undefined) continue;
        output += text.slice(cursor, index);
        output += value;
        spans.push({
          start: index,
          end: index + placeholder.length,
          placeholder,
          type: this.typeByPlaceholder.get(placeholder) ?? 'CUSTOM',
          restoredLength: value.length,
        });
        restoredCount += 1;
        cursor = index + placeholder.length;
      }
      output += text.slice(cursor);
      restored = output;
    }

    const corrupted = new Set<string>();
    let cursor = restored.indexOf('{{');
    while (cursor !== -1 && corrupted.size < 10) {
      corrupted.add(restored.slice(cursor, cursor + 82));
      cursor = restored.indexOf('{{', cursor + 2);
    }

    return { text: restored, restoredCount, corrupted: [...corrupted], spans };
  }

  /**
   * Reads the raw value behind a placeholder this vault issued. Used only for operator-facing
   * redaction history, which seals the value with the hub master key before writing it.
   */
  valueFor(placeholder: string): string | undefined {
    this.assertActive();
    return this.valueByPlaceholder.get(placeholder);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.key.fill(0);
    this.valueByPlaceholder.clear();
    this.placeholderByValue.clear();
    this.typeByPlaceholder.clear();
  }
}
