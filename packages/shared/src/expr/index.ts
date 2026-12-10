export type PathSegment = string | number;

const TEMPLATE_TOKEN_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

/**
 * Parses a dot/bracket property path into traversal segments without eval.
 * Supports forms such as `a.b.c`, `items[0].text`, `[0].id`, and `headers['x-sig']`.
 * Returns `null` when syntax is malformed (e.g. unclosed bracket or unterminated quote).
 */
export function parsePathSegments(path: string): PathSegment[] | null {
  const input = path.trim();
  if (input.length === 0) return [];

  const segments: PathSegment[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (ch === '.') {
      if (i === 0 || i === input.length - 1 || input[i + 1] === '.') {
        return null;
      }
      i += 1;
      continue;
    }

    if (ch === '[') {
      i += 1;
      if (i >= input.length) return null;

      const quote = input[i];
      if (quote === "'" || quote === '"') {
        i += 1;
        let key = '';
        let closed = false;
        while (i < input.length) {
          const current = input[i];
          if (current === '\\' && i + 1 < input.length) {
            key += input[i + 1];
            i += 2;
            continue;
          }
          if (current === quote) {
            closed = true;
            i += 1;
            break;
          }
          key += current;
          i += 1;
        }
        if (!closed || input[i] !== ']') return null;
        i += 1;
        segments.push(key);
      } else {
        const closeIdx = input.indexOf(']', i);
        if (closeIdx === -1) return null;
        const rawIndex = input.slice(i, closeIdx).trim();
        if (!/^\d+$/.test(rawIndex)) return null;
        segments.push(Number(rawIndex));
        i = closeIdx + 1;
      }
      continue;
    }

    let end = i;
    while (end < input.length && input[end] !== '.' && input[end] !== '[') {
      if (input[end] === ']') return null;
      end += 1;
    }
    const key = input.slice(i, end).trim();
    if (key.length === 0) return null;
    segments.push(key);
    i = end;
  }

  return segments;
}

/**
 * Safely reads a nested property from an object or array using dot/bracket notation.
 * Only traverses own properties and blocks prototype-chain keys (`__proto__`, `prototype`, `constructor`).
 */
export function getByPath(source: unknown, path: string): unknown {
  if (source === null || source === undefined) return undefined;
  const segments = parsePathSegments(path);
  if (segments === null || segments.length === 0) return undefined;

  let current: unknown = source;
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined;

    if (typeof segment === 'number') {
      if (Array.isArray(current)) {
        if (segment < 0 || segment >= current.length) return undefined;
        current = current[segment];
        continue;
      }
      if (typeof current === 'object') {
        const key = String(segment);
        if (!Object.hasOwn(current, key)) return undefined;
        current = (current as Record<string, unknown>)[key];
        continue;
      }
      return undefined;
    }

    if (segment === '__proto__' || segment === 'prototype' || segment === 'constructor') {
      return undefined;
    }
    if (typeof current !== 'object') return undefined;
    if (!Object.hasOwn(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }

  return current;
}

export type MissingValueStrategy = 'empty' | 'keep' | { readonly fallback: string };

export interface RenderTemplateOptions {
  /** Behavior when a referenced path resolves to `undefined` or `null`. Defaults to `'empty'`. */
  missing?: MissingValueStrategy;
  /** Optional custom value formatter invoked for defined non-null values. */
  stringify?: (value: unknown, path: string) => string;
}

function defaultStringify(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

/**
 * Single-pass `{{ path }}` template renderer backed by `getByPath`.
 * Substituted values are never re-parsed, preventing nested template injection.
 */
export function renderTemplate(
  template: string,
  context: unknown,
  options?: RenderTemplateOptions,
): string {
  const missingMode = options?.missing ?? 'empty';
  const stringify = options?.stringify;

  return template.replace(TEMPLATE_TOKEN_RE, (fullMatch, rawPath: string) => {
    const trimmedPath = rawPath.trim();
    const value = getByPath(context, trimmedPath);
    if (value === undefined || value === null) {
      if (missingMode === 'empty') return '';
      if (missingMode === 'keep') return fullMatch;
      return missingMode.fallback;
    }
    return stringify ? stringify(value, trimmedPath) : defaultStringify(value);
  });
}
