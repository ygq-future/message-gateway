/** Shared HTTP proxy contract and the single persisted global proxy location. */
export const PROXY_MODES = ['inherit', 'direct', 'custom'] as const;
export type ProxyMode = (typeof PROXY_MODES)[number];

export const GLOBAL_PROXY_SETTING_KEY = 'outbound.proxyUrl';
export const GLOBAL_PROXY_SETTINGS_TABLE = 'webhook_hub_system_settings';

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
