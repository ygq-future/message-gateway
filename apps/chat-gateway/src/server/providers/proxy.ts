import { z } from 'zod';
import { PROXY_DEFAULTS } from '../../defaults';
import { httpProxyUrlSchema } from '../db';
import { PushDeliveryError } from './types';

/**
 * Per-account outbound proxy policy: `inherit` follows the global proxy (or a direct connection
 * when none is configured), `direct` always bypasses the global proxy, and `custom` pins the
 * account to its own proxy. Mirrors the mail-collector mailbox contract.
 */
export const PROVIDER_PROXY_MODES = ['inherit', 'direct', 'custom'] as const;
export type ProviderProxyMode = (typeof PROVIDER_PROXY_MODES)[number];

export const providerProxyModeSchema = z.enum(PROVIDER_PROXY_MODES);

/** Proxy URL field accepted by the account create/update payloads; blank clears it. */
export const providerProxyUrlFieldSchema = z.union([httpProxyUrlSchema, z.literal(''), z.null()]);

export type ProviderProxyResolution =
  | { ok: true; proxyMode: ProviderProxyMode; proxyUrl: string | null }
  | { ok: false; error: string };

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
  const parsed = httpProxyUrlSchema.safeParse(trimmed);
  if (!parsed.success) {
    throw new PushDeliveryError('Proxy URL must be a valid http:// or https:// URL', {
      code: 'PROXY_CONFIG_ERROR',
      retryable: false,
    });
  }
  return parsed.data;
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
  switch (mode) {
    case 'inherit':
      return globalProxyUrl === null || globalProxyUrl.trim().length === 0
        ? null
        : normalizeProviderProxyUrl(globalProxyUrl);
    case 'direct':
      return null;
    case 'custom':
      if (accountProxyUrl === null || accountProxyUrl === undefined || !accountProxyUrl.trim()) {
        throw new PushDeliveryError('A custom proxy is selected but no proxy URL is stored', {
          code: 'PROXY_CONFIG_ERROR',
          retryable: false,
        });
      }
      return normalizeProviderProxyUrl(accountProxyUrl);
    default:
      throw new PushDeliveryError(`Unsupported provider proxy mode "${mode}"`, {
        code: 'PROXY_CONFIG_ERROR',
        retryable: false,
      });
  }
}

function selectProxy(
  mode: ProviderProxyMode,
  candidate: string | null | undefined,
): ProviderProxyResolution {
  if (mode !== 'custom') return { ok: true, proxyMode: mode, proxyUrl: null };
  if (candidate === null || candidate === undefined || !candidate.trim()) {
    return { ok: false, error: 'Proxy URL is required when a custom proxy is selected' };
  }
  try {
    return {
      ok: true,
      proxyMode: 'custom',
      proxyUrl: normalizeProviderProxyUrl(candidate),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid proxy URL' };
  }
}

/**
 * Resolves the proxy selection for a new account. A URL without an explicit mode implies `custom`;
 * without either, the account inherits the global proxy.
 */
export function resolveCreateProviderProxy(
  mode: ProviderProxyMode | undefined,
  proxyUrl: string | null | undefined,
): ProviderProxyResolution {
  const hasUrl = Boolean(proxyUrl?.trim());
  return selectProxy(mode ?? (hasUrl ? 'custom' : 'inherit'), proxyUrl);
}

/**
 * Applies a proxy patch without keeping a stale custom URL behind a mode change: leaving `custom`
 * clears the stored URL, and entering it requires a usable one. A patch that touches neither proxy
 * field keeps the stored selection untouched.
 */
export function resolveProviderProxyPatch(
  existing: { proxyMode: string; proxyUrl: string | null },
  patch: { proxyMode?: ProviderProxyMode; proxyUrl?: string | null },
): ProviderProxyResolution {
  const storedMode = providerProxyModeSchema.safeParse(existing.proxyMode);
  if (patch.proxyMode === undefined && patch.proxyUrl === undefined) {
    const mode = storedMode.success ? storedMode.data : 'inherit';
    return selectProxy(mode, mode === 'custom' ? existing.proxyUrl : null);
  }
  const mode: ProviderProxyMode = patch.proxyMode ?? (patch.proxyUrl ? 'custom' : 'inherit');
  const candidate =
    patch.proxyUrl !== undefined
      ? patch.proxyUrl
      : (storedMode.success ? storedMode.data : 'inherit') === 'custom'
        ? existing.proxyUrl
        : null;
  return selectProxy(mode, candidate);
}
