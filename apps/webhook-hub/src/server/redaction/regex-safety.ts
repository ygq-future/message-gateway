export const MAX_PATTERN_LENGTH = 512;
export const MAX_PATTERN_REPEAT_BOUND = 10_000;
const ALLOWED_FLAGS = 'gims';
const NESTED_QUANTIFIER_RE =
  /\((?:[^()]|\([^()]*\))*(?:[*+]|\{\d+,?\d*\})(?:[^()]|\([^()]*\))*\)(?:[*+]|\{\d*,?\d*\})/;
const MULTIPLE_UNBOUNDED_DOT_RE = /(?:\.\*){2,}|(?:\.\+){2,}/;
const AMBIGUOUS_ALTERNATION_RE = /\([^()]*\|[^()]*\)(?:[*+]|\{\d+,?\d*\})/;
const QUANTIFIER_BOUND_RE = /\{(\d+)(?:,(\d*))?\}/g;

export class RedactionRuleError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RedactionRuleError';
  }
}

export function normalizeRegexFlags(raw: string | null | undefined): string {
  const flags = (raw ?? '').trim();
  const unique = new Set<string>();
  for (const flag of flags) {
    if (!ALLOWED_FLAGS.includes(flag)) {
      throw new RedactionRuleError(`Unsupported regular expression flag "${flag}"`);
    }
    unique.add(flag);
  }
  unique.add('g');
  return [...unique].join('');
}

function assertSafeQuantifiers(pattern: string): void {
  for (const match of pattern.matchAll(QUANTIFIER_BOUND_RE)) {
    const min = Number(match[1]);
    const max = match[2] === undefined || match[2] === '' ? undefined : Number(match[2]);
    if (min > MAX_PATTERN_REPEAT_BOUND || (max !== undefined && max > MAX_PATTERN_REPEAT_BOUND)) {
      throw new RedactionRuleError(
        `Regular expression repeat bound must not exceed ${MAX_PATTERN_REPEAT_BOUND}`,
      );
    }
  }
  if (
    NESTED_QUANTIFIER_RE.test(pattern) ||
    MULTIPLE_UNBOUNDED_DOT_RE.test(pattern) ||
    AMBIGUOUS_ALTERNATION_RE.test(pattern)
  ) {
    throw new RedactionRuleError(
      'Regular expression contains a potentially unsafe nested quantifier',
    );
  }
}

/** Counts capturing groups, ignoring escapes, character classes, non-capturing and lookaround groups. */
export function countCapturingGroups(pattern: string): number {
  let count = 0;
  let inClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === '\\') {
      i += 1;
      continue;
    }
    if (char === '[') {
      inClass = true;
      continue;
    }
    if (char === ']') {
      inClass = false;
      continue;
    }
    if (inClass || char !== '(') continue;
    if (pattern[i + 1] !== '?') {
      count += 1;
      continue;
    }
    const isNamedGroup = pattern[i + 2] === '<' && pattern[i + 3] !== '=' && pattern[i + 3] !== '!';
    if (isNamedGroup) count += 1;
  }
  return count;
}

export function assertCaptureGroupIndex(pattern: string, captureGroup: number): void {
  const groupCount = countCapturingGroups(pattern);
  if (captureGroup > groupCount) {
    throw new RedactionRuleError(
      `Capture group ${captureGroup} exceeds the pattern's ${groupCount} capturing group(s)`,
    );
  }
}

export type CompiledSafePattern = {
  regex: RegExp;
  flags: string;
};

/** Validates operator-supplied regular expressions against input-length and ReDoS guards. */
export function compileSafePattern(pattern: string, flags?: string | null): CompiledSafePattern {
  const trimmed = pattern.trim();
  if (trimmed.length === 0) {
    throw new RedactionRuleError('Regular expression pattern must not be empty');
  }
  if (trimmed.length > MAX_PATTERN_LENGTH) {
    throw new RedactionRuleError(
      `Regular expression pattern must not exceed ${MAX_PATTERN_LENGTH} characters`,
    );
  }
  assertSafeQuantifiers(trimmed);
  const normalizedFlags = normalizeRegexFlags(flags);
  try {
    return { regex: new RegExp(trimmed, normalizedFlags), flags: normalizedFlags };
  } catch (err) {
    throw new RedactionRuleError('Regular expression failed to compile', { cause: err });
  }
}
