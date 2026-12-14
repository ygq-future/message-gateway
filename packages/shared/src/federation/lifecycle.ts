import type { FederationContext } from './context';
import { resolvePeerToken } from './context';
import { announceSelfToPeer, checkPeerHealth, type RemoteDirectory } from './protocol';
import { prunePendingPairs } from './storage';
import {
  FederationError,
  isLoopbackUrl,
  normalizeFederationUrl,
  type FederationPeerId,
  type MediatedPeer,
  type PeerSummary,
} from './types';

/** Refreshes peer health and lets each confirmed peer publish its current URLs. */
export async function syncPeers(
  ctx: FederationContext,
  except?: FederationPeerId,
): Promise<PeerSummary[]> {
  const peers = ctx.confirmedPeers().filter((peer) => peer.id !== except);
  const identities = ctx.confirmedIdentities();
  const self = ctx.getSelf();
  const canAnnounce = self.url.length > 0;

  await Promise.all(
    peers.map(async (peer) => {
      const revision = peer.revision;
      if (canAnnounce) {
        const started = Date.now();
        try {
          const directory = await announceSelfToPeer(
            { url: peer.url, token: resolvePeerToken(ctx, peer) },
            self,
            ctx.clientOptions(),
            identities,
          );
          if (ctx.peers.get(peer.id)?.revision !== revision) return;
          applyHealth(ctx, peer.id, revision, true, Math.max(0, Date.now() - started));
          // The broker's directory only advertises one-hop navigation hints; direct trust is unchanged.
          applyRemoteDirectory(ctx, peer.id, directory);
          return;
        } catch {
          if (ctx.peers.get(peer.id)?.revision !== revision) return;
          clearMediatedPeers(ctx, peer.id);
          // Fall through to a public health probe below.
        }
      }
      const health = await checkPeerHealth(peer, ctx.clientOptions());
      applyHealth(ctx, peer.id, revision, health.online, health.latencyMs);
    }),
  );

  const nowMs = ctx.now();
  prunePendingPairs(ctx.peers, nowMs);
  return ctx.confirmedPeers().map((peer) => ctx.peerSummary(peer));
}

export function applyHealth(
  ctx: FederationContext,
  peerId: FederationPeerId,
  revision: number,
  online: boolean,
  latencyMs: number,
): void {
  const peer = ctx.peers.get(peerId);
  if (!peer || peer.revision !== revision) return;
  peer.status = online ? 'online' : 'offline';
  peer.checkedAt = new Date(ctx.now()).toISOString();
  peer.latencyMs = latencyMs;
}

/** Applies only the caller's self-reported URLs; third-party metadata is never trusted. */
export function applyRemoteDirectory(
  ctx: FederationContext,
  remoteId: FederationPeerId,
  directory: RemoteDirectory,
): boolean {
  if (directory.self.id !== remoteId) return false;
  const peer = ctx.peers.get(remoteId);
  if (!peer || !peer.confirmed) return false;
  recordMediatedPeers(ctx, remoteId, directory);
  if (peer.source === 'env') return false;
  try {
    const url = normalizeFederationUrl(directory.self.url, 'peer url');
    const adminUrl = normalizeFederationUrl(directory.self.adminUrl, 'peer adminUrl');
    if (peer.url === url && peer.adminUrl === adminUrl) return false;
    if (
      !ctx.allowLoopbackRemote &&
      !isLoopbackUrl(peer.url) &&
      (isLoopbackUrl(url) || isLoopbackUrl(adminUrl))
    ) {
      return false;
    }
    peer.url = url;
    peer.adminUrl = adminUrl;
    peer.revision = ctx.nextRevision();
    if (peer.source === 'pair') ctx.persist();
    return true;
  } catch {
    return false;
  }
}

/**
 * Trusted URL update from an authenticated peer. Prevents a remote peer from
 * redirecting an existing non-loopback link to a loopback address.
 */
export function announceFromPeer(
  ctx: FederationContext,
  peerId: FederationPeerId,
  input: { url: string; adminUrl: string },
): PeerSummary {
  const peer = ctx.peers.get(peerId);
  if (!peer || !peer.confirmed) {
    throw new FederationError('Peer is not paired', 'peer_not_found', 404);
  }
  if (peer.source === 'env') return ctx.peerSummary(peer);
  const url = normalizeFederationUrl(input.url, 'peer url');
  const adminUrl = normalizeFederationUrl(input.adminUrl, 'peer adminUrl');
  if (
    !ctx.allowLoopbackRemote &&
    !isLoopbackUrl(peer.url) &&
    (isLoopbackUrl(url) || isLoopbackUrl(adminUrl))
  ) {
    throw new FederationError(
      'A remote peer cannot redirect federation traffic to a loopback address',
      'loopback_redirect_forbidden',
      400,
    );
  }
  if (peer.url !== url || peer.adminUrl !== adminUrl) {
    peer.url = url;
    peer.adminUrl = adminUrl;
    peer.revision = ctx.nextRevision();
    if (peer.source === 'pair') ctx.persist();
  }
  return ctx.peerSummary(peer);
}

/** Explicit admin URL correction. Allowed to override env-seeded peers in local dev. */
export function updatePeerUrls(
  ctx: FederationContext,
  peerId: FederationPeerId,
  input: { url?: string; adminUrl?: string },
): PeerSummary {
  const peer = ctx.peers.get(peerId);
  if (!peer || !peer.confirmed) {
    throw new FederationError('Peer is not paired', 'peer_not_found', 404);
  }
  const url = input.url === undefined ? peer.url : normalizeFederationUrl(input.url, 'url');
  const adminUrl =
    input.adminUrl === undefined
      ? peer.adminUrl
      : normalizeFederationUrl(input.adminUrl, 'adminUrl');
  if (peer.url !== url || peer.adminUrl !== adminUrl) {
    peer.url = url;
    peer.adminUrl = adminUrl;
    peer.revision = ctx.nextRevision();
    if (peer.source === 'pair') ctx.persist();
  }
  return ctx.peerSummary(peer);
}

/** Drops one-hop navigation hints learned from a broker that is no longer reachable. */
export function clearMediatedPeers(ctx: FederationContext, via: FederationPeerId): void {
  for (const [id, peer] of ctx.mediated) {
    if (peer.via === via) ctx.mediated.delete(id);
  }
}

function sameEndpoint(left: string, right: string): boolean {
  if (left === right) return true;
  if (!isLoopbackUrl(left) || !isLoopbackUrl(right)) return false;
  const a = new URL(left);
  const b = new URL(right);
  return a.protocol === b.protocol && a.port === b.port && a.pathname === b.pathname;
}

/**
 * Records one-hop navigation hints from a broker's own directory.
 *
 * These entries only project browser origins into the module switcher. They never
 * become federation peers, never receive tokens, and never survive a restart, so a
 * mediated console is not granted transitive permanent trust.
 */
export function recordMediatedPeers(
  ctx: FederationContext,
  via: FederationPeerId,
  directory: RemoteDirectory,
): void {
  clearMediatedPeers(ctx, via);
  const selfUrl = ctx.getSelf().url;
  for (const identity of directory.peers) {
    if (identity.id === ctx.id || identity.id === via) continue;
    const direct = ctx.peers.get(identity.id);
    if (
      direct &&
      (!identity.pairedAt ||
        (direct.pairedAt && Date.parse(direct.pairedAt) >= Date.parse(identity.pairedAt)))
    )
      continue;
    let url: string;
    let adminUrl: string;
    try {
      url = normalizeFederationUrl(identity.url, 'mediated peer url');
      adminUrl = normalizeFederationUrl(identity.adminUrl, 'mediated peer adminUrl');
    } catch {
      continue;
    }
    if (
      !ctx.allowLoopbackRemote &&
      !isLoopbackUrl(selfUrl) &&
      (isLoopbackUrl(url) || isLoopbackUrl(adminUrl))
    ) {
      continue;
    }
    // A broker can advertise a replacement, but never receives the old direct credentials.
    if (direct) {
      if (
        ctx.pending.has(identity.id) ||
        (sameEndpoint(direct.url, url) && sameEndpoint(direct.adminUrl, adminUrl))
      )
        continue;
      // Retire obsolete credentials locally. Access to the replacement goes through the broker.
      ctx.removePeer(identity.id);
    }
    const candidate: MediatedPeer = { id: identity.id, url, adminUrl, via };
    // Any directly paired broker is equally valid; keep the first discovered path.
    if (!ctx.mediated.has(identity.id)) ctx.mediated.set(identity.id, candidate);
  }
}
