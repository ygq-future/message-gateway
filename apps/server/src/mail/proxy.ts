import {
  readGlobalProxyRaw,
  resolveEffectiveProxyUrl,
  validateHttpProxyUrl,
  writeGlobalProxyUrl,
} from '@mg/shared';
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
  const result = validateHttpProxyUrl(raw, { label: 'Mail proxy URL' });
  if (!result.ok) {
    throw new ImapConnectionError(result.error, 'proxy_error');
  }
  return result.url;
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
export function getStoredGlobalMailProxyUrl(
  handle: MailCollectorDbHandle,
  encryptKey?: string,
): string | null {
  return readGlobalProxyRaw(handle.client, encryptKey);
}

/** Writes the single canonical global proxy source; retained for internal callers/tests. */
export function setGlobalMailProxyUrl(
  handle: MailCollectorDbHandle,
  raw: string | null,
  nowMs = Date.now(),
  encryptKey?: string,
): string | null {
  return writeGlobalProxyUrl(handle.client, normalizeOptionalMailProxyUrl(raw), nowMs, encryptKey);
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
    label: 'Mail proxy URL',
    modeNoun: 'mailbox proxy',
  });
  if (!result.ok) {
    throw new ImapConnectionError(result.error, 'proxy_error');
  }
  return result.url;
}
