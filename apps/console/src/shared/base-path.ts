import {
  BASE_PATH_META_NAME,
  BASE_PATH_PLACEHOLDER,
  normalizeBasePath,
  stripBasePath,
  withBasePath,
} from '@mg/shared/base-path';

function readMetaBasePath(): string | null {
  if (typeof document === 'undefined') return null;
  const meta = document.querySelector(`meta[name="${BASE_PATH_META_NAME}"]`);
  const content = meta?.getAttribute('content')?.trim() ?? '';
  if (!content || content === BASE_PATH_PLACEHOLDER) return null;
  return content;
}

/**
 * Resolves the active console sub-path prefix.
 * Production reads the server-injected `<meta name="mg-base-path">` tag so a single build works
 * under any prefix without relaxing CSP; Vite dev falls back to `import.meta.env.BASE_URL`.
 */
export function getConsoleBasePath(): string {
  const fromMeta = readMetaBasePath();
  if (fromMeta !== null) return normalizeBasePath(fromMeta);
  const envBase = import.meta.env?.BASE_URL;
  if (typeof envBase === 'string' && envBase !== '/' && envBase !== './') {
    return normalizeBasePath(envBase);
  }
  return '';
}

export function withConsoleBasePath(pathname: string): string {
  return withBasePath(pathname, getConsoleBasePath());
}

export function stripConsoleBasePath(pathname: string): string {
  return stripBasePath(pathname, getConsoleBasePath());
}
