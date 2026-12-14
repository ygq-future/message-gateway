import { createHash, createHmac } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';

/** The three services that make up one message-gateway installation. */
export const FEDERATION_PEER_IDS = ['mail-collector', 'webhook-hub', 'chat-gateway'] as const;

export type FederationPeerId = (typeof FEDERATION_PEER_IDS)[number];

export const federationPeerIdSchema = z.enum(FEDERATION_PEER_IDS);

/** Header identifying the caller for legacy/local shared-token federation calls. */
export const FEDERATION_PEER_ID_HEADER = 'x-mg-peer-id';

/** Public remote federation protocol base path (must stay outside `/api` session guards). */
export const FEDERATION_REMOTE_BASE_PATH = '/internal/federation/v1';

export const FEDERATION_LOCAL_PEERS_ENV = 'MG_LOCAL_PEERS';
export const FEDERATION_SYNC_INTERVAL_ENV = 'MG_FEDERATION_SYNC_INTERVAL_MS';
export const FEDERATION_SELF_URL_ENV = 'MG_FEDERATION_URL';
export const FEDERATION_ADMIN_URL_ENV = 'MG_FEDERATION_ADMIN_URL';
export const FEDERATION_ALLOW_LOOPBACK_REMOTE_ENV = 'MG_FEDERATION_ALLOW_LOOPBACK_REMOTE';

export const FEDERATION_DIRECTORY_DIRNAME = 'federation';
export const DEFAULT_FEDERATION_INVITE_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_FEDERATION_SYNC_INTERVAL_MS = 60 * 1000;
export const DEFAULT_FEDERATION_REQUEST_TIMEOUT_MS = 5_000;
export const PEER_TOKEN_MIN_LENGTH = 16;
export const PEER_SSO_KEY_MIN_LENGTH = 32;

export type PeerStatus = 'online' | 'offline' | 'unknown';
export type PeerSource = 'pair' | 'env';

/** Credentials used by backends to call a paired service. Never expose via admin/remote routes. */
export interface PeerConnection {
  url: string;
  token: string;
  adminUrl: string;
  /** Shared per-pair secret for cross-service admin SSO. Never expose via admin/remote routes. */
  ssoKey: string;
}

export interface PeerIdentity {
  id: FederationPeerId;
  url: string;
  adminUrl: string;
}

export interface PeerSummary extends PeerIdentity {
  source: PeerSource;
  status: PeerStatus;
  checkedAt: string | null;
  latencyMs: number | null;
  pairedAt: string | null;
}

/**
 * A module reachable through one directly paired broker. This is a live directory
 * hint only: it is never persisted and never grants direct federation or API trust.
 */
export interface MediatedPeer extends PeerIdentity {
  via: FederationPeerId;
}

export type FederationSelf = PeerIdentity;

export interface PeerSeed {
  url: string;
  adminUrl?: string;
  token?: string;
  ssoKey?: string;
  /** Use the directory's live `currentToken()` getter for this local peer. */
  sharedLocalToken?: boolean;
}

export interface FederationInvite {
  /** Portable one-time code containing inviter origin plus a random secret. */
  code: string;
  expiresAt: string;
  url: string;
  adminUrl: string;
}

export class FederationError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code: string, status = 400) {
    super(message);
    this.name = 'FederationError';
    this.code = code;
    this.status = status;
  }
}

export const peerSeedSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  adminUrl: z.string().trim().min(1).max(2048).optional(),
  token: z.string().trim().min(PEER_TOKEN_MIN_LENGTH).max(1024).optional(),
  ssoKey: z.string().trim().min(PEER_SSO_KEY_MIN_LENGTH).max(1024).optional(),
  sharedLocalToken: z.boolean().optional(),
});

export const peerSeedRecordSchema = z.record(z.string(), peerSeedSchema);

/** Loopback hosts are allowed to use plain HTTP (local dev and tests only). */
export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '[::1]' ||
    /^127(?:\.\d{1,3}){3}$/.test(normalized)
  );
}

export function isLoopbackUrl(value: string): boolean {
  try {
    return isLoopbackHostname(new URL(value).hostname);
  } catch {
    return false;
  }
}

/**
 * Normalizes a federation base URL. HTTPS is required except for loopback HTTP endpoints.
 * Trailing slashes, query strings, fragments, and embedded credentials are rejected/stripped.
 */
export function normalizeFederationUrl(raw: string, field = 'url'): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new FederationError(`${field} is required`, 'invalid_url');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new FederationError(`${field} must be an absolute URL`, 'invalid_url');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new FederationError(`${field} must use HTTPS`, 'insecure_url');
  }
  if (parsed.protocol === 'http:' && !isLoopbackHostname(parsed.hostname)) {
    throw new FederationError(
      `${field} must use HTTPS unless it is a loopback address`,
      'insecure_url',
    );
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new FederationError(`${field} must not embed credentials`, 'invalid_url');
  }
  parsed.hash = '';
  parsed.search = '';
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${pathname}`;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Derives a shared SSO key for local peers whose seed record omits one.
 * Local services that share the same federation token derive the same key.
 */
export function deriveLocalSsoKey(token: string): string {
  return createHmac('sha256', token).update('mg-federation-sso:v1').digest('hex');
}

/** Proof that the pairing peer stored the shared per-pair SSO key. */
export function pairConfirmationProof(
  ssoKey: string,
  selfId: FederationPeerId,
  peerId: FederationPeerId,
): string {
  const [first, second] = [selfId, peerId].sort();
  return createHmac('sha256', ssoKey)
    .update(`mg-federation:pair-confirm:v1:${first}:${second}`)
    .digest('hex');
}

const INVITE_CODE_PREFIX = 'mgf1';
const inviteCodePayloadSchema = z.object({
  url: z.string().min(1),
  adminUrl: z.string().min(1),
});
const INVITE_SECRET_RE = /^[A-Za-z0-9_-]{24,128}$/;

/**
 * Builds a portable invite code that carries the inviter's origin so a peer on a
 * different host can complete pairing with the code alone.
 */
export function encodeInviteCode(origin: PeerIdentity, secret: string): string {
  if (!INVITE_SECRET_RE.test(secret)) {
    throw new FederationError('Invalid invite secret', 'invalid_invite');
  }
  const payload = Buffer.from(
    JSON.stringify({ url: origin.url, adminUrl: origin.adminUrl }),
    'utf8',
  ).toString('base64url');
  return `${INVITE_CODE_PREFIX}.${payload}.${secret}`;
}

export interface DecodedInviteCode {
  url: string;
  adminUrl: string;
}

export function decodeInviteCode(code: string): DecodedInviteCode {
  const trimmed = code.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts[0] !== INVITE_CODE_PREFIX) {
    throw new FederationError('Invalid invite code', 'invalid_invite');
  }
  const [, payload, secret] = parts;
  if (payload === undefined || secret === undefined || !INVITE_SECRET_RE.test(secret)) {
    throw new FederationError('Invalid invite code', 'invalid_invite');
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new FederationError('Invalid invite code', 'invalid_invite');
  }
  const parsed = inviteCodePayloadSchema.safeParse(decoded);
  if (!parsed.success) {
    throw new FederationError('Invalid invite code', 'invalid_invite');
  }
  return {
    url: normalizeFederationUrl(parsed.data.url, 'invite url'),
    adminUrl: normalizeFederationUrl(parsed.data.adminUrl, 'invite adminUrl'),
  };
}

/** Namespaced per-service directory file so services may share one data directory. */
export function peerDirectoryFilePath(dataDir: string, id: string): string {
  return path.join(path.resolve(dataDir), FEDERATION_DIRECTORY_DIRNAME, `${id}.json`);
}
