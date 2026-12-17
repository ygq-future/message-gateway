import { isIPv4, isIPv6 } from 'node:net';
import { normalizeHttpProxyUrl } from '@mg/shared';
import type { FetchLike } from './ai/types';

/** Bun's `fetch` accepts a per-request proxy; the DOM lib does not declare it. */
export type FetchWithProxyInit = RequestInit & {
  proxy?: string;
};

export interface OutboundFetchOptions {
  fetchImpl: FetchLike;
  /** Resolved per request so a saved setting applies without restarting the Hub. */
  resolveProxyUrl: () => string | null;
}

function ipv4Bytes(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    bytes.push(value);
  }
  return bytes;
}

function isPrivateIpv4(host: string): boolean {
  const bytes = ipv4Bytes(host);
  if (!bytes) return false;
  const [first, second] = bytes as [number, number, number, number];
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  );
}

function ipv4FromMappedIpv6(host: string): string | null {
  const suffix = /^::ffff:(.+)$/i.exec(host)?.[1];
  if (!suffix) return null;
  if (isIPv4(suffix)) return suffix;
  const groups = suffix.split(':');
  if (groups.length !== 2) return null;
  if (!groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group))) return null;
  const high = Number.parseInt(groups[0]!, 16);
  const low = Number.parseInt(groups[1]!, 16);
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function isPrivateIpv6(host: string): boolean {
  if (host === '::1' || host === '::') return true;
  const literal = host.split('%', 1)[0] ?? host;
  // `isIPv6` keeps DNS names such as `fc00.example` from being mistaken for ULA literals.
  if (!isIPv6(literal)) return false;
  const mapped = ipv4FromMappedIpv6(literal);
  if (mapped) return isPrivateIpv4(mapped);
  const firstGroup = literal.split(':', 1)[0] ?? '';
  if (!/^[0-9a-f]{1,4}$/i.test(firstGroup)) return false;
  const value = Number.parseInt(firstGroup, 16);
  // Unique local (fc00::/7) and link-local (fe80::/10).
  return (value & 0xfe00) === 0xfc00 || (value & 0xffc0) === 0xfe80;
}

/**
 * Loopback, RFC1918/ULA/link-local and single-label LAN hostnames never leave through the
 * external proxy: paired services, Ollama-style local AI endpoints and mail collectors keep their
 * direct path. Public endpoints are the only ones proxied.
 */
export function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (host.length === 0) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan')) return true;
  if (isPrivateIpv4(host) || isPrivateIpv6(host)) return true;
  return !host.includes('.') && !host.includes(':');
}

/** True only for http(s) URLs whose host is external and therefore proxy-eligible. */
export function shouldProxyUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return !isLocalOrPrivateHost(url.hostname);
}

function requestUrl(input: RequestInfo | URL): string | null {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (typeof Request !== 'undefined' && input instanceof Request) return input.url;
  return null;
}

/** Adds Bun's `proxy` field only when a proxy applies; otherwise the caller's init is untouched. */
export function withOutboundProxy(
  init: RequestInit | undefined,
  proxyUrl: string | null | undefined,
): RequestInit | undefined {
  if (!proxyUrl) return init;
  const proxied: FetchWithProxyInit = {
    ...(init ?? {}),
    proxy: proxyUrl,
  };
  return proxied;
}

/**
 * Wraps the process fetch so external AI calls, model downloads and provider probes honour the
 * persisted global proxy while local/internal requests stay direct. Proxy settings are read per
 * request, so saving a new URL takes effect immediately.
 */
export function createOutboundFetch(options: OutboundFetchOptions): FetchLike {
  return (input, init) => {
    const url = requestUrl(input);
    const proxyUrl = url && shouldProxyUrl(url) ? options.resolveProxyUrl() : null;
    return options.fetchImpl(input, withOutboundProxy(init, proxyUrl));
  };
}

export interface AiProviderFetchOptions {
  fetchImpl: FetchLike;
  proxyMode?: string;
  proxyUrl?: string | null;
  /** Global proxy resolver; absent means inherit behaves like the base fetch. */
  resolveGlobalProxyUrl?: () => string | null;
}

/**
 * Applies an AI node's proxy policy: `inherit` follows the global proxy for external hosts,
 * `direct` bypasses every proxy, and `custom` pins the node to its own validated HTTP(S) proxy.
 */
export function createAiProviderFetch(options: AiProviderFetchOptions): FetchLike {
  const mode = options.proxyMode ?? 'inherit';
  if (mode === 'direct') return options.fetchImpl;
  if (mode === 'inherit') {
    if (!options.resolveGlobalProxyUrl) return options.fetchImpl;
    return createOutboundFetch({
      fetchImpl: options.fetchImpl,
      resolveProxyUrl: options.resolveGlobalProxyUrl,
    });
  }
  if (mode === 'custom') {
    const custom = normalizeHttpProxyUrl(options.proxyUrl);
    if (!custom) {
      return () => Promise.reject(new Error('AI provider custom proxy URL is invalid or missing'));
    }
    return (input, init) => options.fetchImpl(input, withOutboundProxy(init, custom));
  }
  return () => Promise.reject(new Error(`Unsupported AI provider proxy mode "${mode}"`));
}
