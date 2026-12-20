import { normalizeHttpProxyUrl, resolveEffectiveProxyUrl } from '@mg/shared/proxy';
import { PROXY_DEFAULTS } from '../../defaults';
import { PushDeliveryError } from './types';

export {
  PROXY_MODES as PROVIDER_PROXY_MODES,
  proxyModeSchema as providerProxyModeSchema,
  proxyUrlFieldSchema as providerProxyUrlFieldSchema,
  resolveCreateProxy as resolveCreateProviderProxy,
  resolveProxyPatch as resolveProviderProxyPatch,
  type ProxyMode as ProviderProxyMode,
  type ProxyResolution as ProviderProxyResolution,
} from '@mg/shared/proxy';

/** Validates a configured proxy URL, failing closed when it cannot be used. */
export function normalizeProviderProxyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new PushDeliveryError('Proxy URL is empty', {
      code: 'PROXY_CONFIG_ERROR',
      retryable: false,
    });
  }
  if (trimmed.length > PROXY_DEFAULTS.maxUrlLength) {
    throw new PushDeliveryError('Proxy URL is too long', {
      code: 'PROXY_CONFIG_ERROR',
      retryable: false,
    });
  }
  const normalized = normalizeHttpProxyUrl(trimmed);
  if (!normalized) {
    throw new PushDeliveryError('Proxy URL must be a valid http:// or https:// URL', {
      code: 'PROXY_CONFIG_ERROR',
      retryable: false,
    });
  }
  return normalized;
}

/**
 * Resolves the proxy an outbound call must use. A configured proxy is never dropped silently: an
 * unusable URL, a missing custom URL, or an unknown mode rejects the call instead of connecting
 * directly behind the operator's back.
 */
export function resolveProviderProxyUrl(
  mode: string,
  accountProxyUrl: string | null | undefined,
  globalProxyUrl: string | null,
): string | null {
  const result = resolveEffectiveProxyUrl(mode, accountProxyUrl, globalProxyUrl, {
    maxLength: PROXY_DEFAULTS.maxUrlLength,
    label: 'Proxy URL',
    modeNoun: 'provider proxy',
  });
  if (!result.ok) {
    throw new PushDeliveryError(result.error, {
      code: 'PROXY_CONFIG_ERROR',
      retryable: false,
    });
  }
  return result.url;
}
