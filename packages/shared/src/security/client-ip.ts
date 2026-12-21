const requestRemoteIpStore = new WeakMap<Request, string>();

/** Attaches the direct socket peer IP from `Bun.serve` (`server.requestIP(req)?.address`). */
export function attachRequestRemoteIp(request: Request, address: string | null | undefined): void {
  if (!address) return;
  const normalized = normalizeIp(address);
  if (normalized.length > 0) {
    requestRemoteIpStore.set(request, normalized);
  }
}

/** Reads the previously attached direct socket peer IP, if any. */
export function getRequestRemoteIp(request: Request): string | undefined {
  return requestRemoteIpStore.get(request);
}

function normalizeIp(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/^\[|\]$/g, '')
    .split('%')[0]
    ?.toLowerCase();
  if (!trimmed) return '';
  if (trimmed.startsWith('::ffff:')) {
    const mapped = trimmed.slice('::ffff:'.length);
    if (ipv4ToInt(mapped) !== null) return mapped;
  }
  return trimmed;
}

function ipv4ToInt(address: string): number | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value << 8) | octet;
  }
  return value >>> 0;
}

/** Parses comma/whitespace-separated trusted reverse proxy IPs or IPv4 CIDRs. */
export function parseTrustedProxyIps(raw: string | undefined): readonly string[] {
  if (!raw || raw.trim().length === 0) return [];
  const entries: string[] = [];
  for (const token of raw.split(/[\s,]+/)) {
    const trimmed = token.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.includes('/')) {
      const [base, prefixStr] = trimmed.split('/');
      const prefix = Number(prefixStr);
      if (
        base &&
        ipv4ToInt(normalizeIp(base)) !== null &&
        Number.isInteger(prefix) &&
        prefix >= 0 &&
        prefix <= 32
      ) {
        entries.push(`${normalizeIp(base)}/${prefix}`);
      }
      continue;
    }
    const normalized = normalizeIp(trimmed);
    if (normalized.length > 0) entries.push(normalized);
  }
  return entries;
}

function matchesTrustedEntry(ip: string, entry: string): boolean {
  if (entry.includes('/')) {
    const [base, prefixStr] = entry.split('/');
    const ipInt = ipv4ToInt(ip);
    const baseInt = base ? ipv4ToInt(base) : null;
    const prefix = Number(prefixStr);
    if (ipInt === null || baseInt === null || !Number.isInteger(prefix)) return false;
    if (prefix === 0) return true;
    const mask = (0xffffffff << (32 - prefix)) >>> 0;
    return (ipInt & mask) === (baseInt & mask);
  }
  return ip === entry;
}

/** Returns `true` when `remoteIp` matches an explicitly configured trusted proxy IP or CIDR. */
export function isTrustedProxyIp(remoteIp: string, trustedProxies: readonly string[]): boolean {
  if (trustedProxies.length === 0) return false;
  const normalized = normalizeIp(remoteIp);
  if (!normalized) return false;
  return trustedProxies.some((entry) => matchesTrustedEntry(normalized, entry));
}

/**
 * Resolves the effective client IP safely:
 * - Honors forwarding headers ONLY when the direct socket peer IP is in `trustedProxies`.
 * - Walks `x-forwarded-for` right-to-left to stop at the first untrusted hop, preventing
 *   client-spoofed leftmost entries from bypassing rate limits.
 * - Otherwise returns the direct socket peer IP (or `'unknown'` when unavailable).
 */
export function resolveClientIp(request: Request, trustedProxies: readonly string[] = []): string {
  const remoteIp = getRequestRemoteIp(request);
  if (remoteIp && isTrustedProxyIp(remoteIp, trustedProxies)) {
    const forwardedFor = request.headers.get('x-forwarded-for');
    if (forwardedFor) {
      const hops = forwardedFor.split(',').map(normalizeIp).filter(Boolean);
      for (let i = hops.length - 1; i >= 0; i -= 1) {
        const hop = hops[i];
        if (hop && !isTrustedProxyIp(hop, trustedProxies)) {
          return hop;
        }
      }
      if (hops[0]) return hops[0];
    }
    const realIp = normalizeIp(request.headers.get('x-real-ip') ?? '');
    if (realIp) return realIp;
    const cfIp = normalizeIp(request.headers.get('cf-connecting-ip') ?? '');
    if (cfIp) return cfIp;
  }
  return remoteIp ?? 'unknown';
}
