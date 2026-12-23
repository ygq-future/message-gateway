import net from 'node:net';
import { redactProxyCredentials, validateHttpProxyUrl } from '@mg/shared/proxy';
import type { BackupProxyTestResponse } from '@mg/shared/contracts';
import type { FetchLike } from '../ai/types';
import { withOutboundProxy } from '../outbound-proxy';

const DEFAULT_PROXY_TCP_TIMEOUT_MS = 3_000;
const DEFAULT_PROXY_HTTP_TIMEOUT_MS = 5_000;
const DEFAULT_PROXY_PROBE_TARGET = 'https://www.gstatic.com/generate_204';

export interface ProbeHttpProxyOptions {
  /** Override outbound HTTP probe target (useful for isolated tests). */
  targetUrl?: string;
  /** Override TCP handshake timeout in ms. */
  tcpTimeoutMs?: number;
  /** Override HTTP probe timeout in ms. */
  httpTimeoutMs?: number;
  /** Override fetch implementation for tests. */
  fetchImpl?: FetchLike;
}

function checkTcpPort(host: string, port: number, timeoutMs: number): Promise<string | null> {
  const { promise, resolve } = Promise.withResolvers<string | null>();
  const socket = new net.Socket();
  let settled = false;
  const finish = (err: string | null) => {
    if (settled) return;
    settled = true;
    socket.destroy();
    resolve(err);
  };
  socket.setTimeout(timeoutMs);
  socket.once('connect', () => finish(null));
  socket.once('timeout', () => finish(`Connection to proxy timed out after ${timeoutMs}ms`));
  socket.once('error', (err) => finish(err.message || 'TCP connection failed'));
  socket.connect(port, host);
  return promise;
}

/**
 * Verifies an HTTP/HTTPS proxy by performing a TCP handshake to the proxy endpoint first, then
 * issuing a lightweight proxied HEAD request so auth failures (407) and dead upstreams surface
 * before backup import activates mail/chat/AI workers.
 */
export async function probeHttpProxy(
  rawProxyUrl: string,
  options?: ProbeHttpProxyOptions,
): Promise<BackupProxyTestResponse> {
  const validated = validateHttpProxyUrl(rawProxyUrl, { label: 'Global proxy URL' });
  if (!validated.ok) {
    return {
      ok: false,
      proxyUrl: rawProxyUrl,
      reachable: false,
      latencyMs: 0,
      error: validated.error,
    };
  }

  const normalized = validated.url;
  const redacted = redactProxyCredentials(normalized);
  const parsed = new URL(normalized);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  const tcpTimeoutMs = options?.tcpTimeoutMs ?? DEFAULT_PROXY_TCP_TIMEOUT_MS;
  const httpTimeoutMs = options?.httpTimeoutMs ?? DEFAULT_PROXY_HTTP_TIMEOUT_MS;
  const targetUrl = options?.targetUrl ?? DEFAULT_PROXY_PROBE_TARGET;
  const fetchImpl: FetchLike = options?.fetchImpl ?? fetch;

  const startedAt = performance.now();
  const tcpError = await checkTcpPort(host, port, tcpTimeoutMs);
  if (tcpError !== null) {
    return {
      ok: false,
      proxyUrl: redacted,
      reachable: false,
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
      error: tcpError,
    };
  }

  try {
    const response = await fetchImpl(
      targetUrl,
      withOutboundProxy(
        {
          method: 'HEAD',
          redirect: 'manual',
          signal: AbortSignal.timeout(httpTimeoutMs),
        },
        normalized,
      ),
    );
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
    if (response.status === 407) {
      return {
        ok: false,
        proxyUrl: redacted,
        reachable: true,
        latencyMs,
        statusCode: 407,
        error: 'Proxy authentication required (HTTP 407)',
      };
    }
    if (response.status >= 500) {
      return {
        ok: false,
        proxyUrl: redacted,
        reachable: true,
        latencyMs,
        statusCode: response.status,
        error: `Proxy upstream returned HTTP ${response.status}`,
      };
    }
    return {
      ok: true,
      proxyUrl: redacted,
      reachable: true,
      latencyMs,
      statusCode: response.status,
    };
  } catch (err) {
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      proxyUrl: redacted,
      reachable: true,
      latencyMs,
      error: message,
    };
  }
}
