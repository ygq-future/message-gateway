import { z } from 'zod';
import { decryptSecret, encryptSecret } from './security/crypto';

/** Shared HTTP proxy contract and the single persisted global proxy location. */
export const PROXY_MODES = ['inherit', 'direct', 'custom'] as const;
export type ProxyMode = (typeof PROXY_MODES)[number];

export const PROXY_URL_MAX_LENGTH = 2048;
export const GLOBAL_PROXY_SETTING_KEY = 'outbound.proxyUrl';
export const GLOBAL_PROXY_SETTINGS_TABLE = 'webhook_hub_system_settings';
export const GLOBAL_PROXY_AAD = 'mg:global-proxy:v1';
export const ENCRYPTED_PROXY_PREFIX = 'enc:';

const URL_CREDENTIALS_RE = /([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi;
const REDACTED_CREDENTIALS_RE = /^[a-z][a-z0-9+.-]*:\/\/\*\*\*@/i;

export const proxyModeSchema = z.enum(PROXY_MODES);

/** Accepts only absolute http(s) proxy URLs; returns the trimmed URL or null. */
export function normalizeHttpProxyUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return trimmed;
}

export const httpProxyUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(PROXY_URL_MAX_LENGTH)
  .refine((value) => normalizeHttpProxyUrl(value) !== null, {
    error: 'Proxy URL must be a valid http:// or https:// URL',
  });

/** Proxy URL field accepted by create/update payloads; blank or null clears it. */
export const proxyUrlFieldSchema = z.union([httpProxyUrlSchema, z.literal(''), z.null()]);

export type ProxyResolution =
  { ok: true; proxyMode: ProxyMode; proxyUrl: string | null } | { ok: false; error: string };

/** Strips URL userinfo so proxy credentials never reach logs, hints, or admin diagnostics. */
export function redactProxyCredentials(value: string): string {
  return value.replace(URL_CREDENTIALS_RE, '$1***@');
}

/** True when a proxy URL carries the redacted `***@` userinfo placeholder. */
export function isRedactedProxyUrl(value: string | null | undefined): boolean {
  return typeof value === 'string' && REDACTED_CREDENTIALS_RE.test(value.trim());
}

/**
 * Encrypts a proxy URL for SQLite storage using AES-256-GCM when it contains credentials or an
 * explicit key is supplied. Keeps plain `http(s)` strings without userinfo readable when empty.
 */
export function encryptStoredProxyUrl(
  rawUrl: string | null | undefined,
  encryptKey: string,
  aad: string,
): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith(ENCRYPTED_PROXY_PREFIX)) return trimmed;
  return `${ENCRYPTED_PROXY_PREFIX}${encryptSecret(trimmed, encryptKey, aad)}`;
}

/**
 * Decrypts an `enc:...` proxy URL from SQLite. Plaintext legacy rows pass through unchanged so
 * existing databases continue working transparently until rewritten.
 */
export function decryptStoredProxyUrl(
  stored: string | null | undefined,
  encryptKey: string | undefined,
  aad: string,
): string | null {
  if (!stored) return null;
  const trimmed = stored.trim();
  if (trimmed.length === 0) return null;
  if (!trimmed.startsWith(ENCRYPTED_PROXY_PREFIX)) return trimmed;
  if (!encryptKey) return null;
  try {
    return decryptSecret(trimmed.slice(ENCRYPTED_PROXY_PREFIX.length), encryptKey, aad);
  } catch {
    return null;
  }
}

/**
 * Preserves existing stored credentials when a client submits back the redacted `http://***@host`
 * representation unchanged (e.g. while editing an unrelated account setting).
 */
export function preserveRedactedProxyUrl(
  incoming: string | null | undefined,
  existingDecrypted: string | null | undefined,
): string | null | undefined {
  if (!incoming || !existingDecrypted) return incoming;
  if (
    isRedactedProxyUrl(incoming) &&
    incoming.trim() === redactProxyCredentials(existingDecrypted)
  ) {
    return existingDecrypted;
  }
  return incoming;
}

/** Resolves a stored account's proxy mode, tolerating rows written before `proxyMode` existed. */
export function proxyModeOf(account: {
  proxyMode?: string | null;
  proxyUrl?: string | null;
}): ProxyMode {
  if (account.proxyMode === 'inherit' || account.proxyMode === 'direct') return account.proxyMode;
  if (account.proxyMode === 'custom') return 'custom';
  return account.proxyUrl ? 'custom' : 'inherit';
}

function selectProxy(mode: ProxyMode, candidate: string | null | undefined): ProxyResolution {
  if (mode !== 'custom') return { ok: true, proxyMode: mode, proxyUrl: null };
  if (candidate === null || candidate === undefined || !candidate.trim()) {
    return { ok: false, error: 'Proxy URL is required when a custom proxy is selected' };
  }
  const trimmed = candidate.trim();
  if (trimmed.length > PROXY_URL_MAX_LENGTH) {
    return { ok: false, error: 'Proxy URL is too long' };
  }
  const normalized = normalizeHttpProxyUrl(trimmed);
  if (!normalized) return { ok: false, error: 'Proxy URL must be a valid http:// or https:// URL' };
  return { ok: true, proxyMode: 'custom', proxyUrl: normalized };
}

/**
 * Resolves the proxy selection for a new account. A URL without an explicit mode implies `custom`;
 * without either, the account inherits the global proxy.
 */
export function resolveCreateProxy(
  mode: ProxyMode | undefined,
  proxyUrl: string | null | undefined,
): ProxyResolution {
  const hasUrl = Boolean(proxyUrl?.trim());
  return selectProxy(mode ?? (hasUrl ? 'custom' : 'inherit'), proxyUrl);
}

/**
 * Applies a proxy patch without keeping a stale custom URL behind a mode change: leaving `custom`
 * clears the stored URL, and entering it requires a usable one.
 */
export function resolveProxyPatch(
  existing: { proxyMode: string; proxyUrl: string | null },
  patch: { proxyMode?: ProxyMode; proxyUrl?: string | null },
): ProxyResolution {
  const storedMode = proxyModeSchema.safeParse(existing.proxyMode);
  const effectiveStored = storedMode.success ? storedMode.data : proxyModeOf(existing);
  if (patch.proxyMode === undefined && patch.proxyUrl === undefined) {
    return selectProxy(effectiveStored, effectiveStored === 'custom' ? existing.proxyUrl : null);
  }
  const mode: ProxyMode = patch.proxyMode ?? (patch.proxyUrl ? 'custom' : 'inherit');
  const candidate =
    patch.proxyUrl !== undefined
      ? patch.proxyUrl
      : effectiveStored === 'custom'
        ? existing.proxyUrl
        : null;
  return selectProxy(mode, candidate);
}

/** Validates and trims a configured http(s) proxy URL using the canonical length limit. */
export function validateHttpProxyUrl(
  raw: string,
  options: { maxLength?: number; label?: string } = {},
): { ok: true; url: string } | { ok: false; error: string } {
  const maxLength = options.maxLength ?? PROXY_URL_MAX_LENGTH;
  const label = options.label ?? 'Proxy URL';
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: false, error: `${label} is empty` };
  if (trimmed.length > maxLength) return { ok: false, error: `${label} is too long` };
  const normalized = normalizeHttpProxyUrl(trimmed);
  if (!normalized) {
    return { ok: false, error: `${label} must be a valid http:// or https:// URL` };
  }
  return { ok: true, url: normalized };
}

/**
 * Fail-closed runtime proxy URL resolver shared across Mail Collector and Chat Gateway.
 */
export function resolveEffectiveProxyUrl(
  mode: string,
  accountProxyUrl: string | null | undefined,
  globalProxyUrl: string | null,
  options: { maxLength?: number; label?: string; modeNoun?: string } = {},
): { ok: true; url: string | null } | { ok: false; error: string } {
  const modeNoun = options.modeNoun ?? 'proxy';

  switch (mode) {
    case 'inherit':
      return globalProxyUrl === null || globalProxyUrl.trim().length === 0
        ? { ok: true, url: null }
        : validateHttpProxyUrl(globalProxyUrl, options);
    case 'direct':
      return { ok: true, url: null };
    case 'custom':
      if (accountProxyUrl === null || accountProxyUrl === undefined || !accountProxyUrl.trim()) {
        return { ok: false, error: 'A custom proxy is selected but no proxy URL is stored' };
      }
      return validateHttpProxyUrl(accountProxyUrl, options);
    default:
      return { ok: false, error: `Unsupported ${modeNoun} mode "${mode}"` };
  }
}
