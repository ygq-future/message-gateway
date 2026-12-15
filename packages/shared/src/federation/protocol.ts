import { DEFAULT_FEDERATION_REQUEST_TIMEOUT_MS } from '../defaults';
import { z } from 'zod';
import {
  FEDERATION_PEER_ID_HEADER,
  FEDERATION_REMOTE_BASE_PATH,
  federationPeerIdSchema,
  normalizeFederationUrl,
  type FederationPeerId,
  type PeerIdentity,
  type PeerSummary,
} from './types';

const isoDateTimeSchema = z.iso.datetime({ offset: true });

export const remotePeerIdentitySchema = z.object({
  id: federationPeerIdSchema,
  pairedAt: isoDateTimeSchema.optional(),
  url: z.string().trim().min(1).max(2048),
  adminUrl: z.string().trim().min(1).max(2048),
});

export const remoteDirectorySchema = z.object({
  ok: z.literal(true),
  self: remotePeerIdentitySchema,
  peers: z.array(remotePeerIdentitySchema).default([]),
});

export const pairClaimRequestSchema = z.object({
  code: z.string().trim().min(8).max(4096),
  peer: remotePeerIdentitySchema,
  token: z.string().trim().min(8).max(1024),
});

export const pairClaimResponseSchema = z.object({
  ok: z.literal(true),
  peer: remotePeerIdentitySchema,
  token: z.string().trim().min(8).max(1024),
  ssoKey: z.string().trim().min(8).max(1024),
  pairedAt: isoDateTimeSchema,
  directory: z.array(remotePeerIdentitySchema).default([]),
});

export const pairConfirmRequestSchema = z.object({
  proof: z.string().trim().min(8).max(512),
});

export const announceRequestSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  adminUrl: z.string().trim().min(1).max(2048),
  peers: z.array(remotePeerIdentitySchema).optional(),
});

export const revokeRequestSchema = z.object({}).optional();
export const revokeResponseSchema = z.object({
  ok: z.literal(true),
  revokedId: federationPeerIdSchema,
});

export type RemotePeerIdentity = z.infer<typeof remotePeerIdentitySchema>;
export type RemoteDirectory = z.infer<typeof remoteDirectorySchema>;
export type PairClaimRequest = z.infer<typeof pairClaimRequestSchema>;
export type PairClaimResponse = z.infer<typeof pairClaimResponseSchema>;

export interface FederationClientOptions {
  /** This service id, sent as `x-mg-peer-id` for legacy/local shared-token peers. */
  selfId: FederationPeerId;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class FederationRemoteError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = 'remote_error') {
    super(message);
    this.name = 'FederationRemoteError';
    this.status = status;
    this.code = code;
  }
}

interface RemoteTarget {
  url: string;
  token: string;
}

function endpoint(baseUrl: string, suffix: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${FEDERATION_REMOTE_BASE_PATH}${suffix}`;
}

function readErrorBody(body: unknown): { message?: string; code?: string } {
  if (body === null || typeof body !== 'object') return {};
  const record = body as Record<string, unknown>;
  return {
    message: typeof record.error === 'string' ? record.error : undefined,
    code: typeof record.code === 'string' ? record.code : undefined,
  };
}

async function requestJson<T>(
  url: string,
  init: RequestInit,
  schema: z.ZodType<T>,
  options: FederationClientOptions,
): Promise<T> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FEDERATION_REQUEST_TIMEOUT_MS;
  const headers = new Headers(init.headers);
  headers.set('accept', 'application/json');
  headers.set(FEDERATION_PEER_ID_HEADER, options.selfId);
  if (init.body !== undefined) headers.set('content-type', 'application/json');

  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      headers,
      redirect: 'error',
      signal: timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined,
    });
  } catch (error) {
    throw new FederationRemoteError(
      error instanceof Error
        ? `Remote peer unreachable: ${error.message}`
        : 'Remote peer unreachable',
      502,
      'remote_unreachable',
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const parsed = readErrorBody(body);
    throw new FederationRemoteError(
      parsed.message ?? `Remote peer responded ${response.status}`,
      response.status,
      parsed.code ?? 'remote_rejected',
    );
  }

  const validated = schema.safeParse(body);
  if (!validated.success) {
    throw new FederationRemoteError(
      'Remote peer returned an invalid response',
      502,
      'invalid_response',
    );
  }
  return validated.data;
}

export async function claimPairing(
  target: RemoteTarget,
  body: PairClaimRequest,
  options: FederationClientOptions,
): Promise<PairClaimResponse> {
  return requestJson(
    endpoint(target.url, '/pair/claim'),
    { method: 'POST', body: JSON.stringify(body) },
    pairClaimResponseSchema,
    options,
  );
}

export async function confirmPairing(
  target: RemoteTarget,
  proof: string,
  options: FederationClientOptions,
): Promise<RemoteDirectory> {
  return requestJson(
    endpoint(target.url, '/pair/confirm'),
    {
      method: 'POST',
      body: JSON.stringify({ proof }),
      headers: { authorization: `Bearer ${target.token}` },
    },
    remoteDirectorySchema,
    options,
  );
}

export async function fetchPeerDirectory(
  target: RemoteTarget,
  options: FederationClientOptions,
): Promise<RemoteDirectory> {
  return requestJson(
    endpoint(target.url, '/directory'),
    { method: 'GET', headers: { authorization: `Bearer ${target.token}` } },
    remoteDirectorySchema,
    options,
  );
}

export async function announceSelfToPeer(
  target: RemoteTarget,
  self: PeerIdentity,
  options: FederationClientOptions,
  peers: PeerIdentity[],
): Promise<RemoteDirectory> {
  return requestJson(
    endpoint(target.url, '/announce'),
    {
      method: 'POST',
      body: JSON.stringify({ url: self.url, adminUrl: self.adminUrl, peers }),
      headers: { authorization: `Bearer ${target.token}` },
    },
    remoteDirectorySchema,
    options,
  );
}

export async function revokeAtPeer(
  target: RemoteTarget,
  options: FederationClientOptions,
): Promise<{ revokedId: FederationPeerId }> {
  return requestJson(
    endpoint(target.url, '/revoke'),
    { method: 'POST', headers: { authorization: `Bearer ${target.token}` } },
    revokeResponseSchema,
    options,
  );
}

export interface PeerHealthResult {
  online: boolean;
  latencyMs: number;
}

/**
 * Probes the peer's public health endpoint. Falls back to `adminUrl` when the
 * internal API origin is not directly reachable.
 */
export async function checkPeerHealth(
  peer: Pick<PeerSummary, 'url' | 'adminUrl'>,
  options: Pick<FederationClientOptions, 'fetchImpl' | 'timeoutMs'>,
): Promise<PeerHealthResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FEDERATION_REQUEST_TIMEOUT_MS;
  const candidates = [...new Set([peer.url, peer.adminUrl].filter((url) => url.length > 0))];

  for (const base of candidates) {
    const started = Date.now();
    try {
      const response = await fetchImpl(`${normalizeHealthBase(base)}/api/health`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        redirect: 'error',
        signal: timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined,
      });
      if (response.ok) {
        return { online: true, latencyMs: Math.max(0, Date.now() - started) };
      }
    } catch {
      // Try the next candidate origin.
    }
  }
  return { online: false, latencyMs: 0 };
}

function normalizeHealthBase(base: string): string {
  try {
    return normalizeFederationUrl(base);
  } catch {
    return base.replace(/\/+$/, '');
  }
}
