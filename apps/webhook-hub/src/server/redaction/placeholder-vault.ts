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
    this.assertActive();
    let restoredCount = 0;
    let restored = text;

    if (this.valueByPlaceholder.size > 0) {
      const pattern = new RegExp(
        [...this.valueByPlaceholder.keys()]
          .sort((a, b) => b.length - a.length)
          .map(escapeRegExp)
          .join('|'),
        'g',
      );
      restored = text.replace(pattern, (token) => {
        restoredCount += 1;
        return this.valueByPlaceholder.get(token) ?? token;
      });
    }

    const corrupted = new Set<string>();
    let cursor = restored.indexOf('{{');
    while (cursor !== -1 && corrupted.size < 10) {
      corrupted.add(restored.slice(cursor, cursor + 82));
      cursor = restored.indexOf('{{', cursor + 2);
    }

    return { text: restored, restoredCount, corrupted: [...corrupted] };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.key.fill(0);
    this.valueByPlaceholder.clear();
    this.placeholderByValue.clear();
  }
}
