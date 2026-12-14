import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { MailCollectorDbHandle } from './db';
import { systemSettings } from './db/schema';
import { ImapConnectionError } from './imap/types';
import { readSetting, writeSetting } from './settings';

/**
 * `inherit` uses the global proxy (or a direct connection when none is configured), `direct`
 * always bypasses the global proxy, and `custom` pins this account to its own proxy.
 */
export const MAIL_PROXY_MODES = ['inherit', 'direct', 'custom'] as const;
export type MailProxyMode = (typeof MAIL_PROXY_MODES)[number];

export const DEFAULT_MAIL_PROXY_MODE: MailProxyMode = 'inherit';
export const MAIL_PROXY_URL_SETTING_KEY = 'imap.proxyUrl';
export const MAIL_PROXY_MAX_URL_LENGTH = 2048;

const URL_CREDENTIALS_RE = /([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi;

function isHttpProxyUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Mirrors the Chat Gateway `defaultProxyUrl` contract: HTTP CONNECT proxies only, expressed as
 * a valid `http://` or `https://` URL.
 */
export const mailProxyUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAIL_PROXY_MAX_URL_LENGTH)
  .refine(isHttpProxyUrl, { error: 'Proxy URL must be a valid http:// or https:// URL' });

/** Normalizes a configured proxy URL, failing closed when it cannot be used. */
export function normalizeMailProxyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new ImapConnectionError('Mail proxy URL is empty', 'proxy_error');
  }
  if (trimmed.length > MAIL_PROXY_MAX_URL_LENGTH) {
    throw new ImapConnectionError('Mail proxy URL is too long', 'proxy_error');
  }
  if (!isHttpProxyUrl(trimmed)) {
    throw new ImapConnectionError(
      'Mail proxy URL must be a valid http:// or https:// URL',
      'proxy_error',
    );
  }
  return trimmed;
}

export function normalizeOptionalMailProxyUrl(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  return trimmed.length === 0 ? null : normalizeMailProxyUrl(trimmed);
}

/** Raw persisted global proxy value; validated only when a connection resolves it. */
export function getStoredGlobalMailProxyUrl(handle: MailCollectorDbHandle): string | null {
  const value = readSetting(handle, MAIL_PROXY_URL_SETTING_KEY);
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

export function setGlobalMailProxyUrl(
  handle: MailCollectorDbHandle,
  raw: string | null,
  nowMs = Date.now(),
): string | null {
  const normalized = normalizeOptionalMailProxyUrl(raw);
  if (normalized === null) {
    handle.db
      .delete(systemSettings)
      .where(eq(systemSettings.key, MAIL_PROXY_URL_SETTING_KEY))
      .run();
    return null;
  }
  writeSetting(handle, MAIL_PROXY_URL_SETTING_KEY, normalized, nowMs);
  return normalized;
}

/**
 * Resolves the proxy a connection must use. A configured proxy is never dropped silently: an
 * unusable URL or a missing custom URL rejects the connection instead of leaking a direct one.
 */
export function resolveMailProxyUrl(
  mode: string,
  accountProxyUrl: string | null | undefined,
  globalProxyUrl: string | null,
): string | null {
  switch (mode) {
    case 'inherit':
      return globalProxyUrl === null ? null : normalizeMailProxyUrl(globalProxyUrl);
    case 'direct':
      return null;
    case 'custom':
      if (
        accountProxyUrl === null ||
        accountProxyUrl === undefined ||
        accountProxyUrl.trim() === ''
      ) {
        throw new ImapConnectionError(
          'A custom proxy is selected but no proxy URL is stored',
          'proxy_error',
        );
      }
      return normalizeMailProxyUrl(accountProxyUrl);
    default:
      throw new ImapConnectionError(`Unsupported mailbox proxy mode "${mode}"`, 'proxy_error');
  }
}

/** Strips URL userinfo so proxy credentials never reach logs or admin diagnostics. */
export function redactProxyCredentials(value: string): string {
  return value.replace(URL_CREDENTIALS_RE, '$1***@');
}
