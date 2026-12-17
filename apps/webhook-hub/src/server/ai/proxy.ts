import { normalizeHttpProxyUrl, PROXY_MODES, type ProxyMode } from '@mg/shared';
import { z } from 'zod';

export const AI_PROXY_MODES = PROXY_MODES;
export type AiProxyMode = ProxyMode;

export const aiProxyModeSchema = z.enum(AI_PROXY_MODES);

export const aiProxyUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((value) => normalizeHttpProxyUrl(value) !== null, {
    error: 'Proxy URL must be a valid http:// or https:// URL',
  });

/** Proxy URL field accepted by AI provider create/update payloads; blank clears it. */
export const aiProxyUrlFieldSchema = z.union([aiProxyUrlSchema, z.literal(''), z.null()]);

export type AiProxyResolution =
  { ok: true; proxyMode: AiProxyMode; proxyUrl: string | null } | { ok: false; error: string };

export function aiProxyModeOf(account: {
  proxyMode?: string | null;
  proxyUrl?: string | null;
}): AiProxyMode {
  if (account.proxyMode === 'inherit' || account.proxyMode === 'direct') return account.proxyMode;
  if (account.proxyMode === 'custom') return 'custom';
  return account.proxyUrl ? 'custom' : 'inherit';
}

function selectProxy(mode: AiProxyMode, candidate: string | null | undefined): AiProxyResolution {
  if (mode !== 'custom') return { ok: true, proxyMode: mode, proxyUrl: null };
  if (candidate === null || candidate === undefined || !candidate.trim()) {
    return { ok: false, error: 'Proxy URL is required when a custom proxy is selected' };
  }
  const normalized = normalizeHttpProxyUrl(candidate);
  if (!normalized) return { ok: false, error: 'Proxy URL must be a valid http:// or https:// URL' };
  return { ok: true, proxyMode: 'custom', proxyUrl: normalized };
}

export function resolveCreateAiProviderProxy(
  mode: AiProxyMode | undefined,
  proxyUrl: string | null | undefined,
): AiProxyResolution {
  const hasUrl = Boolean(proxyUrl?.trim());
  return selectProxy(mode ?? (hasUrl ? 'custom' : 'inherit'), proxyUrl);
}

export function resolveAiProviderProxyPatch(
  existing: { proxyMode: string; proxyUrl: string | null },
  patch: { proxyMode?: AiProxyMode; proxyUrl?: string | null },
): AiProxyResolution {
  const storedMode = aiProxyModeSchema.safeParse(existing.proxyMode);
  if (patch.proxyMode === undefined && patch.proxyUrl === undefined) {
    const mode = storedMode.success ? storedMode.data : aiProxyModeOf(existing);
    return selectProxy(mode, mode === 'custom' ? existing.proxyUrl : null);
  }
  const mode: AiProxyMode = patch.proxyMode ?? (patch.proxyUrl ? 'custom' : 'inherit');
  const candidate =
    patch.proxyUrl !== undefined
      ? patch.proxyUrl
      : (storedMode.success ? storedMode.data : aiProxyModeOf(existing)) === 'custom'
        ? existing.proxyUrl
        : null;
  return selectProxy(mode, candidate);
}
