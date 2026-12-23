/** Browser-safe sub-path helpers shared by the server listener, console UI, and dev/build scripts. */

export const BASE_PATH_META_NAME = 'mg-base-path';
export const BASE_PATH_PLACEHOLDER = '__MG_BASE_PATH__';

const INVALID_BASE_PATH_CHARS = /[\\?#]/;
const WHITESPACE_RE = /\s/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Normalizes a configured URL sub-path prefix:
 * - `''`, `'/'`, `null`, `undefined` -> `''` (mounted at root)
 * - `'console'`, `'/console'`, `'/console/'` -> `'/console'`
 * - `'/tools/mg/'` -> `'/tools/mg'`
 *
 * Throws on traversal segments, empty inner segments (`//`), query/hash delimiters, backslashes,
 * whitespace, or control characters.
 */
export function normalizeBasePath(raw: string | null | undefined): string {
  if (raw == null) return '';
  if (hasControlChar(raw)) {
    throw new Error(`Invalid base path "${raw}": must not contain control characters`);
  }
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '/') return '';
  if (INVALID_BASE_PATH_CHARS.test(trimmed)) {
    throw new Error(`Invalid base path "${raw}": must not contain "?", "#", or "\\\\"`);
  }
  if (WHITESPACE_RE.test(trimmed)) {
    throw new Error(`Invalid base path "${raw}": must not contain whitespace`);
  }
  const withoutEdges = trimmed.replace(/^\/+|\/+$/g, '');
  if (withoutEdges === '') return '';
  const segments = withoutEdges.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new Error(`Invalid base path "${raw}": invalid segment "${segment}"`);
    }
  }
  return `/${segments.join('/')}`;
}

/** Prepends a normalized `basePath` to an app-relative URL path. */
export function withBasePath(pathname: string, basePath: string): string {
  const normalizedBase = normalizeBasePath(basePath);
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  if (!normalizedBase) return normalizedPath;
  return `${normalizedBase}${normalizedPath}`;
}

/** Returns whether an incoming request `pathname` falls strictly within `basePath`. */
export function matchesBasePath(pathname: string, basePath: string): boolean {
  const normalizedBase = normalizeBasePath(basePath);
  if (!normalizedBase) return true;
  return pathname === normalizedBase || pathname.startsWith(`${normalizedBase}/`);
}

/** Strips a normalized `basePath` prefix from `pathname`, keeping a leading `/`. */
export function stripBasePath(pathname: string, basePath: string): string {
  const normalizedBase = normalizeBasePath(basePath);
  const raw = pathname || '/';
  if (!normalizedBase) return raw;
  if (raw === normalizedBase) return '/';
  if (raw.startsWith(`${normalizedBase}/`)) {
    return raw.slice(normalizedBase.length) || '/';
  }
  return raw;
}
