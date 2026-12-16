import type { ProviderProxyMode } from './api';

/** Same HTTP/HTTPS contract the server enforces for global and per-account proxy URLs. */
export function isValidProviderProxyUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Hides userinfo so a proxy hint never exposes credentials embedded in the URL. */
export function redactProxyUrlCredentials(value: string): string {
  return value.replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi, '$1***@');
}

/**
 * Builds the proxy fields for a create/update payload: a non-custom mode never carries a URL, so a
 * stale value can never be stored behind an `inherit` or `direct` selection.
 */
export function buildProviderProxyPayload(
  mode: ProviderProxyMode,
  proxyUrl: string,
): { proxyMode: ProviderProxyMode; proxyUrl: string | null } {
  return {
    proxyMode: mode,
    proxyUrl: mode === 'custom' ? proxyUrl.trim() : null,
  };
}

/** Resolves a stored account's proxy mode, tolerating legacy rows written before the column existed. */
export function providerProxyModeOf(account: {
  proxyMode?: string | null;
  proxyUrl?: string | null;
}): ProviderProxyMode {
  if (account.proxyMode === 'inherit' || account.proxyMode === 'direct') {
    return account.proxyMode;
  }
  if (account.proxyMode === 'custom') return 'custom';
  return account.proxyUrl ? 'custom' : 'inherit';
}
