import { normalizeHttpProxyUrl, proxyModeOf, redactProxyCredentials } from '@mg/shared/proxy';
import type { ProviderProxyMode } from './api';

/** Same HTTP/HTTPS contract the server enforces for global and per-account proxy URLs. */
export function isValidProviderProxyUrl(raw: string): boolean {
  return normalizeHttpProxyUrl(raw) !== null;
}

export { redactProxyCredentials as redactProxyUrlCredentials, proxyModeOf as providerProxyModeOf };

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
