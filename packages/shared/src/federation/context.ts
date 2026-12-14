import type { FederationClientOptions, RemoteDirectory } from './protocol';
import type { StoredInvite, StoredPeer } from './storage';
import type {
  FederationPeerId,
  FederationSelf,
  MediatedPeer,
  PeerIdentity,
  PeerSummary,
} from './types';

/**
 * Internal capability surface shared by the directory facade, trust lifecycle,
 * and sync/health modules. Not part of the public `@mg/shared` API.
 */
export interface FederationContext {
  readonly id: FederationPeerId;
  readonly token: string;
  readonly currentToken: (() => string) | undefined;
  readonly allowLoopbackRemote: boolean;
  readonly inviteTtlMs: number;
  readonly peers: Map<string, StoredPeer>;
  readonly pending: Map<string, StoredPeer>;
  removePeer(peerId: FederationPeerId): boolean;
  /** One-hop navigation targets learned from a directly paired broker (never persisted). */
  readonly mediated: Map<string, MediatedPeer>;
  readonly invites: StoredInvite[];
  now(): number;
  clientOptions(): FederationClientOptions;
  getSelf(): FederationSelf;
  requireIdentity(): PeerIdentity;
  persist(): void;
  nextRevision(): number;
  confirmedPeers(): StoredPeer[];
  confirmedIdentities(): PeerIdentity[];
  mediatedPeers(): MediatedPeer[];
  remoteDirectory(): RemoteDirectory;
  peerSummary(peer: StoredPeer): PeerSummary;
}

/** Resolves a peer's bearer token, following live local rotation when enabled. */
export function resolvePeerToken(
  ctx: Pick<FederationContext, 'currentToken'>,
  peer: StoredPeer,
): string {
  if (peer.sharedLocalToken && ctx.currentToken) {
    const current = ctx.currentToken();
    if (current.length > 0) return current;
  }
  return peer.token;
}
