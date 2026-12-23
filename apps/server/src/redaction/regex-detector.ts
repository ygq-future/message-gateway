import { REDACTION_LIMITS } from '@mg/shared/contracts';
import { compileSafePattern } from './regex-safety';
import type { RedactionRule } from './rules';
import type { DetectedSpan, RuleValidator, SyncRedactionDetector } from './types';
import { isValidCnIdCard, isValidLuhn } from './validators';

export const MAX_SCAN_TEXT_LENGTH = REDACTION_LIMITS.maxScanTextLength;
export const MAX_MATCHES_PER_RULE = REDACTION_LIMITS.maxMatchesPerRule;

export class RedactionInputTooLargeError extends Error {
  constructor(length: number, limit: number) {
    super(`Redaction input length ${length} exceeds the ${limit} character scan limit`);
    this.name = 'RedactionInputTooLargeError';
  }
}

interface CompiledRule {
  rule: RedactionRule;
  regex: RegExp;
  validator: RuleValidator;
}

function passValidator(validator: RuleValidator, value: string): boolean {
  if (validator === 'cn_id') return isValidCnIdCard(value);
  if (validator === 'luhn') return isValidLuhn(value);
  return true;
}

export function resolveDetectedSpans(spans: readonly DetectedSpan[]): DetectedSpan[] {
  const ordered = [...spans].sort(
    (a, b) => a.start - b.start || b.end - a.end || a.sortOrder - b.sortOrder,
  );
  const resolved: DetectedSpan[] = [];
  let lastEnd = -1;
  for (const span of ordered) {
    if (span.start < lastEnd || span.start < 0 || span.end <= span.start) continue;
    resolved.push(span);
    lastEnd = span.end;
  }
  return resolved;
}

/**
 * Deterministic regex detector backed by persisted redaction rules.
 * Input length and per-rule match counts are bounded to keep operator patterns safe.
 */
export class RegexDetector implements SyncRedactionDetector {
  readonly id = 'regex';
  private readonly compiled: CompiledRule[];
  private readonly maxTextLength: number;
  private readonly maxMatchesPerRule: number;

  constructor(
    rules: readonly RedactionRule[],
    options?: { maxTextLength?: number; maxMatchesPerRule?: number },
  ) {
    this.maxTextLength = options?.maxTextLength ?? MAX_SCAN_TEXT_LENGTH;
    const maxMatches = options?.maxMatchesPerRule ?? MAX_MATCHES_PER_RULE;
    this.compiled = rules.map((rule) => {
      const compiled = compileSafePattern(rule.pattern, rule.flags);
      // `d` exposes capture-group offsets without re-scanning substrings.
      const regex = new RegExp(compiled.regex.source, `${compiled.flags}d`);
      return { rule, regex, validator: rule.validator };
    });
    this.maxMatchesPerRule = maxMatches;
  }

  detect(text: string): DetectedSpan[] {
    if (text.length === 0) return [];
    if (text.length > this.maxTextLength) {
      throw new RedactionInputTooLargeError(text.length, this.maxTextLength);
    }

    const spans: DetectedSpan[] = [];
    for (const compiled of this.compiled) {
      const { rule, regex, validator } = compiled;
      regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      let matches = 0;
      while ((match = regex.exec(text)) !== null) {
        if (match[0].length === 0) {
          regex.lastIndex += 1;
          continue;
        }
        matches += 1;
        if (matches > this.maxMatchesPerRule) break;

        const group = rule.captureGroup;
        const value = match[group];
        const indices = match.indices?.[group];
        if (value === undefined || value.length === 0 || indices === undefined) continue;
        if (!passValidator(validator, value)) continue;

        spans.push({
          start: indices[0],
          end: indices[1],
          type: rule.placeholderType,
          value,
          ruleId: rule.id,
          ruleKey: rule.key,
          sortOrder: rule.sortOrder,
        });
      }
    }

    return resolveDetectedSpans(spans);
  }
}
