import { randomBytes } from 'node:crypto';
import { constantTimeEqual } from '../security/crypto';
import { resolvePeerToken, type FederationContext } from './context';
import {
  claimPairing,
  confirmPairing as confirmPairingAtPeer,
  revokeAtPeer,
  type RemoteDirectory,
} from './protocol';
import { applyRemoteDirectory } from './lifecycle';
import { pruneInvites, prunePendingPairs, type StoredInvite } from './storage';
import {
  FederationError,
  PEER_SSO_KEY_MIN_LENGTH,
  PEER_TOKEN_MIN_LENGTH,
  decodeInviteCode,
  encodeInviteCode,
  federationPeerIdSchema,
  isLoopbackUrl,
  normalizeFederationUrl,
  pairConfirmationProof,
  sha256Hex,
  type FederationInvite,
  type FederationPeerId,
  type PeerConnection,
  type PeerIdentity,
  type PeerSummary,
} from './types';

export interface ClaimInviteResult {
  ok: true;
  peer: PeerIdentity;
  token: string;
  ssoKey: string;
  pairedAt: string;
  directory: PeerIdentity[];
}

export function getPeerConnection(ctx: FederationContext, id: string): PeerConnection | undefined {
  if (id === ctx.id) return undefined;
  const peer = ctx.peers.get(id);
  if (!peer || !peer.confirmed) return undefined;
  return {
    url: peer.url,
    token: resolvePeerToken(ctx, peer),
    adminUrl: peer.adminUrl,
    ssoKey: peer.ssoKey,
  };
}

/**
 * Resolves a bearer token issued to a paired peer. Returns the caller's service id.
 * Tokens are stored only as SHA-256 hashes.
 */
export function validatePeerToken(
  ctx: FederationContext,
  token: string,
  options?: { allowPending?: boolean },
): FederationPeerId | undefined {
  if (token.length === 0) return undefined;
  const digest = sha256Hex(token);
  if (options?.allowPending) {
    prunePendingPairs(ctx.pending, ctx.now());
    for (const peer of ctx.pending.values()) {
      if (peer.inboundTokenHash && constantTimeEqual(digest, peer.inboundTokenHash)) return peer.id;
    }
  }
  for (const peer of ctx.peers.values()) {
    if (peer.inboundTokenHash === null) continue;
    if (!peer.confirmed && !options?.allowPending) continue;
    if (constantTimeEqual(digest, peer.inboundTokenHash)) return peer.id;
  }
  return undefined;
}

export function isLocalToken(ctx: FederationContext, token: string): boolean {
  const current = ctx.currentToken?.() ?? ctx.token;
  return token.length > 0 && current.length > 0 && constantTimeEqual(token, current);
}

export interface AuthenticateRemoteOptions {
  /** Only pairing confirmation may authenticate a not-yet-confirmed peer token. */
  allowPending?: boolean;
}

/**
 * Authenticates a remote federation request. Per-peer tokens identify the caller;
 * legacy/local shared tokens additionally require an `x-mg-peer-id` header.
 */
export function authenticateRemote(
  ctx: FederationContext,
  token: string,
  peerIdHeader: string | undefined,
  options?: AuthenticateRemoteOptions,
): FederationPeerId | undefined {
  if (token.length === 0) return undefined;
  if (isLocalToken(ctx, token)) {
    const candidate = federationPeerIdSchema.safeParse(peerIdHeader ?? '');
    if (!candidate.success || candidate.data === ctx.id) return undefined;
    const peer = ctx.peers.get(candidate.data);
    return peer?.confirmed && peer.source === 'env' ? peer.id : undefined;
  }
  const identity = validatePeerToken(ctx, token, { allowPending: options?.allowPending });
  if (identity === undefined) return undefined;
  if (peerIdHeader !== undefined && peerIdHeader !== identity) return undefined;
  return identity;
}

export function createInvite(ctx: FederationContext): FederationInvite {
  const identity = ctx.requireIdentity();
  const secret = randomBytes(24).toString('base64url');
  const code = encodeInviteCode(identity, secret);
  const nowMs = ctx.now();
  const expiresAt = new Date(nowMs + ctx.inviteTtlMs).toISOString();
  ctx.invites.push({
    codeHash: sha256Hex(code),
    createdAt: new Date(nowMs).toISOString(),
    expiresAt,
    usedAt: null,
    url: identity.url,
    adminUrl: identity.adminUrl,
  });
  replaceInvites(ctx, pruneInvites(ctx.invites, nowMs));
  ctx.persist();
  return { code, expiresAt, url: identity.url, adminUrl: identity.adminUrl };
}

export function claimInvite(
  ctx: FederationContext,
  input: { code: string; peer: PeerIdentity; token: string },
): ClaimInviteResult {
  const nowMs = ctx.now();
  replaceInvites(ctx, pruneInvites(ctx.invites, nowMs));
  pruneStalePending(ctx, nowMs);
  const code = input.code.trim();
  const codeHash = sha256Hex(code);
  const invite = ctx.invites.find(
    (candidate) => candidate.usedAt === null && constantTimeEqual(codeHash, candidate.codeHash),
  );
  if (!invite) {
    throw new FederationError(
      'Invite code is invalid, expired, or already used',
      'invite_not_found',
      404,
    );
  }
  if (Date.parse(invite.expiresAt) <= nowMs) {
    throw new FederationError(
      'Invite code is invalid, expired, or already used',
      'invite_not_found',
      404,
    );
  }

  const decoded = decodeInviteCode(code);
  if (input.peer.id === ctx.id) {
    throw new FederationError('A service cannot pair with itself', 'self_pairing', 400);
  }
  prunePendingPairs(ctx.pending, nowMs);
  if (ctx.pending.has(input.peer.id)) {
    throw new FederationError(
      'A pairing with this peer is already in progress',
      'pairing_in_progress',
      409,
    );
  }
  const peerUrl = normalizeFederationUrl(input.peer.url, 'peer url');
  const peerAdminUrl = normalizeFederationUrl(input.peer.adminUrl, 'peer adminUrl');
  if (
    !ctx.allowLoopbackRemote &&
    !isLoopbackUrl(decoded.url) &&
    (isLoopbackUrl(peerUrl) || isLoopbackUrl(peerAdminUrl))
  ) {
    throw new FederationError(
      'Remote pairing requires a reachable service address',
      'loopback_pairing_forbidden',
      400,
    );
  }
  if (!ctx.allowLoopbackRemote && isLoopbackUrl(decoded.url) && !isLoopbackUrl(peerUrl)) {
    throw new FederationError(
      'A loopback-only service cannot pair with a remote service',
      'loopback_pairing_forbidden',
      400,
    );
  }
  const token = input.token.trim();
  if (token.length < PEER_TOKEN_MIN_LENGTH) {
    throw new FederationError('Peer token is too short', 'invalid_token', 400);
  }

  invite.usedAt = new Date(nowMs).toISOString();
  const inboundToken = randomBytes(32).toString('hex');
  const ssoKey = randomBytes(32).toString('hex');
  const pairedAt = new Date(nowMs).toISOString();
  ctx.pending.set(input.peer.id, {
    id: input.peer.id,
    url: peerUrl,
    adminUrl: peerAdminUrl,
    token,
    ssoKey,
    inboundTokenHash: sha256Hex(inboundToken),
    pairedAt,
    confirmed: false,
    source: 'pair',
    sharedLocalToken: false,
    status: 'unknown',
    checkedAt: null,
    latencyMs: null,
    revision: ctx.nextRevision(),
  });
  ctx.persist();

  const self = ctx.getSelf();
  return {
    ok: true,
    peer: {
      id: ctx.id,
      url: invite.url || self.url,
      adminUrl: invite.adminUrl || self.adminUrl || self.url,
    },
    token: inboundToken,
    ssoKey,
    pairedAt,
    directory: ctx.confirmedIdentities(),
  };
}

/** Activates a pending reciprocal pairing after the peer proves it stored the SSO key. */
export function confirmPairing(
  ctx: FederationContext,
  peerId: FederationPeerId,
  proof: string,
): RemoteDirectory {
  prunePendingPairs(ctx.pending, ctx.now());
  const peer = ctx.pending.get(peerId);
  if (!peer || peer.source !== 'pair' || peer.confirmed) {
    throw new FederationError('Pairing is not pending for this peer', 'pairing_not_pending', 404);
  }
  const expected = pairConfirmationProof(peer.ssoKey, ctx.id, peerId);
  if (!constantTimeEqual(proof, expected)) {
    throw new FederationError('Pairing confirmation failed', 'invalid_pair_confirmation', 401);
  }
  peer.confirmed = true;
  peer.pairedAt = new Date(ctx.now()).toISOString();
  peer.revision = ctx.nextRevision();
  ctx.pending.delete(peerId);
  ctx.peers.set(peerId, peer);
  ctx.persist();
  return ctx.remoteDirectory();
}

/**
 * Joins a remote peer via its one-time invite code. The code carries the inviter
 * origin, so callers normally provide only the code.
 */
export async function pairWith(
  ctx: FederationContext,
  input: { code: string; url?: string },
): Promise<PeerSummary> {
  const decoded = decodeInviteCode(input.code);
  const targetUrl = normalizeFederationUrl(input.url ?? decoded.url, 'peer url');
  const self = ctx.requireIdentity();
  pruneStalePending(ctx, ctx.now());
  if (!ctx.allowLoopbackRemote && isLoopbackUrl(self.url) && !isLoopbackUrl(targetUrl)) {
    throw new FederationError(
      'A loopback-only service cannot pair with a remote service',
      'loopback_pairing_forbidden',
      400,
    );
  }

  const tokenForPeer = randomBytes(32).toString('hex');
  const client = ctx.clientOptions();
  const claim = await claimPairing(
    { url: targetUrl, token: tokenForPeer },
    { code: input.code.trim(), peer: self, token: tokenForPeer },
    client,
  );
  if (claim.peer.id === ctx.id) {
    throw new FederationError('Remote service returned an invalid identity', 'invalid_peer', 502);
  }
  const peerUrl = normalizeFederationUrl(claim.peer.url, 'peer url');
  const peerAdminUrl = normalizeFederationUrl(claim.peer.adminUrl, 'peer adminUrl');
  if (
    !ctx.allowLoopbackRemote &&
    !isLoopbackUrl(targetUrl) &&
    (isLoopbackUrl(peerUrl) || isLoopbackUrl(peerAdminUrl))
  ) {
    throw new FederationError(
      'Remote pairing requires a reachable service address',
      'loopback_pairing_forbidden',
      400,
    );
  }
  prunePendingPairs(ctx.pending, ctx.now());
  if (claim.ssoKey.length < PEER_SSO_KEY_MIN_LENGTH) {
    throw new FederationError('Remote service returned an invalid SSO key', 'invalid_peer', 502);
  }

  const peerId = claim.peer.id;
  if (ctx.pending.has(peerId)) {
    throw new FederationError(
      'A pairing with this peer is already in progress',
      'pairing_in_progress',
      409,
    );
  }
  const attemptHash = sha256Hex(tokenForPeer);
  ctx.pending.set(peerId, {
    id: peerId,
    url: peerUrl,
    adminUrl: peerAdminUrl,
    token: claim.token,
    ssoKey: claim.ssoKey,
    inboundTokenHash: attemptHash,
    pairedAt: claim.pairedAt,
    confirmed: false,
    source: 'pair',
    sharedLocalToken: false,
    status: 'unknown',
    checkedAt: null,
    latencyMs: null,
    revision: ctx.nextRevision(),
  });

  try {
    const proof = pairConfirmationProof(claim.ssoKey, ctx.id, peerId);
    const directory = await confirmPairingAtPeer(
      { url: targetUrl, token: claim.token },
      proof,
      client,
    );
    const peer = ctx.pending.get(peerId);
    if (!peer || peer.inboundTokenHash !== attemptHash) {
      throw new FederationError(
        'Pairing was superseded during confirmation',
        'pairing_superseded',
        409,
      );
    }
    peer.confirmed = true;
    peer.pairedAt = new Date(ctx.now()).toISOString();
    peer.revision = ctx.nextRevision();
    ctx.pending.delete(peerId);
    ctx.peers.set(peerId, peer);
    ctx.persist();
    applyRemoteDirectory(ctx, peerId, directory);
    return ctx.peerSummary(peer);
  } finally {
    if (ctx.pending.get(peerId)?.inboundTokenHash === attemptHash) ctx.pending.delete(peerId);
  }
}

/**
 * Revokes a pairing. Local trust is removed before the best-effort remote
 * notification so the old token stops authenticating immediately.
 */
export async function revokePeer(
  ctx: FederationContext,
  peerId: FederationPeerId,
  options?: { notify?: boolean },
): Promise<{ revokedId: FederationPeerId; remoteNotified: boolean }> {
  const peer = ctx.peers.get(peerId);
  if (!peer) {
    throw new FederationError('Peer is not paired', 'peer_not_found', 404);
  }
  ctx.pending.delete(peerId);
  ctx.peers.delete(peerId);
  ctx.persist();
  let remoteNotified = false;
  if ((options?.notify ?? true) && peer.confirmed) {
    try {
      await revokeAtPeer(
        { url: peer.url, token: resolvePeerToken(ctx, peer) },
        ctx.clientOptions(),
      );
      remoteNotified = true;
    } catch {
      remoteNotified = false;
    }
  }
  return { revokedId: peerId, remoteNotified };
}

/** Removes a peer without calling back (used by an authenticated remote revoke). */
export function removePeer(ctx: FederationContext, peerId: FederationPeerId): boolean {
  ctx.pending.delete(peerId);
  const existed = ctx.peers.delete(peerId);
  if (existed) ctx.persist();
  return existed;
}

function replaceInvites(ctx: FederationContext, next: StoredInvite[]): void {
  ctx.invites.splice(0, ctx.invites.length, ...next);
}

function pruneStalePending(ctx: FederationContext, nowMs: number): void {
  const before = ctx.peers.size;
  prunePendingPairs(ctx.peers, nowMs);
  if (ctx.peers.size !== before) ctx.persist();
}
