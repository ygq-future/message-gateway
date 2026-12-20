import {
  normalizeHttpProxyUrl,
  readGlobalProxyRaw,
  resolveEffectiveProxyUrl,
  writeGlobalProxyUrl,
} from '@mg/shared';
import { MAIL_PROXY_DEFAULTS } from '../defaults';
import type { MailCollectorDbHandle } from './db';
import { ImapConnectionError } from './imap/types';

export {
  PROXY_MODES as MAIL_PROXY_MODES,
  httpProxyUrlSchema as mailProxyUrlSchema,
  redactProxyCredentials,
  type ProxyMode as MailProxyMode,
} from '@mg/shared/proxy';

export const MAIL_PROXY_URL_SETTING_KEY = 'imap.proxyUrl';

/** Normalizes a configured proxy URL, failing closed when it cannot be used. */
export function normalizeMailProxyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new ImapConnectionError('Mail proxy URL is empty', 'proxy_error');
  }
  if (trimmed.length > MAIL_PROXY_DEFAULTS.maxUrlLength) {
    throw new ImapConnectionError('Mail proxy URL is too long', 'proxy_error');
  }
  const normalized = normalizeHttpProxyUrl(trimmed);
  if (!normalized) {
    throw new ImapConnectionError(
      'Mail proxy URL must be a valid http:// or https:// URL',
      'proxy_error',
    );
  }
  return normalized;
}

export function normalizeOptionalMailProxyUrl(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  return trimmed.length === 0 ? null : normalizeMailProxyUrl(trimmed);
}

/**
 * Raw persisted global proxy value from the single Hub-owned source; validated only when a
 * connection resolves it. Legacy mail-local keys are converged at startup.
 */
export function getStoredGlobalMailProxyUrl(handle: MailCollectorDbHandle): string | null {
  return readGlobalProxyRaw(handle.client);
}

/** Writes the single canonical global proxy source; retained for internal callers/tests. */
export function setGlobalMailProxyUrl(
  handle: MailCollectorDbHandle,
  raw: string | null,
  nowMs = Date.now(),
): string | null {
  return writeGlobalProxyUrl(handle.client, normalizeOptionalMailProxyUrl(raw), nowMs);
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
  if (mode === 'inherit' && globalProxyUrl !== null && globalProxyUrl.trim() === '') {
    throw new ImapConnectionError('Mail proxy URL is empty', 'proxy_error');
  }
  const result = resolveEffectiveProxyUrl(mode, accountProxyUrl, globalProxyUrl, {
    maxLength: MAIL_PROXY_DEFAULTS.maxUrlLength,
    label: 'Mail proxy URL',
    modeNoun: 'mailbox proxy',
  });
  if (!result.ok) {
    throw new ImapConnectionError(result.error, 'proxy_error');
  }
  return result.url;
}
