import {
  DEFAULT_FEDERATION_INVITE_TTL_MS,
  DEFAULT_FEDERATION_REQUEST_TIMEOUT_MS,
  DEFAULT_FEDERATION_SYNC_INTERVAL_MS,
} from '../defaults';
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { z } from 'zod';
import type { FederationContext } from './context';
import { announceFromPeer, clearMediatedPeers, syncPeers, updatePeerUrls } from './lifecycle';
import type { FederationClientOptions, RemoteDirectory } from './protocol';
import {
  pruneInvites,
  prunePendingPairs,
  readDirectoryFile,
  writeDirectoryFile,
  type PersistedDirectory,
  type StoredInvite,
  type StoredPeer,
} from './storage';
import {
  authenticateRemote as authenticateRemoteWith,
  claimInvite as claimInviteWith,
  confirmPairing as confirmPairingWith,
  createInvite as createInviteWith,
  getPeerConnection,
  isLocalToken as isLocalTokenWith,
  pairWith as pairWithWith,
  removePeer as removePeerWith,
  revokePeer as revokePeerWith,
  validatePeerToken as validatePeerTokenWith,
  type ClaimInviteResult,
} from './trust';
import {
  FEDERATION_ADMIN_URL_ENV,
  FEDERATION_ALLOW_LOOPBACK_REMOTE_ENV,
  FEDERATION_LOCAL_PEERS_ENV,
  FEDERATION_PEER_IDS,
  FEDERATION_SELF_URL_ENV,
  FEDERATION_SYNC_INTERVAL_ENV,
  FederationError,
  PEER_TOKEN_MIN_LENGTH,
  deriveLocalSsoKey,
  federationPeerIdSchema,
  isLoopbackUrl,
  normalizeFederationUrl,
  peerDirectoryFilePath,
  peerSeedSchema,
  type FederationInvite,
  type FederationPeerId,
  type FederationSelf,
  type MediatedPeer,
  type PeerConnection,
  type PeerIdentity,
  type PeerSummary,
} from './types';

export interface FederationDirectoryOptions {
  /** This service id (one of `FEDERATION_PEER_IDS`). */
  id: string;
  /** Directory root. This service persists to `<dataDir>/federation/<id>.json`. */
  dataDir: string;
  /** This service's local federation token (legacy/shared-token fallback authentication). */
  token: string;
  /** Optional live getter for local token rotation; used by seeds marked `sharedLocalToken`. */
  currentToken?: () => string;
  /** Explicit public/internal API base URL. Defaults to `MG_FEDERATION_URL`. */
  selfUrl?: string;
  /** Explicit browser-facing admin URL. Defaults to `MG_FEDERATION_ADMIN_URL` or `selfUrl`. */
  adminUrl?: string;
  /** Parsed or raw `MG_LOCAL_PEERS` record (`id -> {url, adminUrl, token, ssoKey?}`). */
  localPeers?: unknown;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** `0` disables the background sync timer. */
  syncIntervalMs?: number;
  inviteTtlMs?: number;
  requestTimeoutMs?: number;
}

/**
 * Persistent federation directory for one service instance.
 *
 * Pairing is reciprocal: the inviter issues a one-time code carrying its origin;
 * the joining peer claims it, receives a freshly issued inbound token plus a shared
 * SSO key, then proves it stored the SSO key before the inviter activates the link.
 */
export class FederationDirectory implements FederationContext {
  readonly id: FederationPeerId;
  readonly dataDir: string;
  readonly directoryPath: string;
  readonly token: string;
  readonly currentToken: (() => string) | undefined;
  readonly allowLoopbackRemote: boolean;
  readonly inviteTtlMs: number;
  readonly peers = new Map<string, StoredPeer>();
  readonly pending = new Map<string, StoredPeer>();
  /** One-hop navigation targets learned from a broker. Runtime-only; never persisted. */
  readonly mediated = new Map<string, MediatedPeer>();
  readonly invites: StoredInvite[] = [];

  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly nowProvider: () => number;
  private readonly requestTimeoutMs: number;

  private selfUrl = '';
  private readonly localDefaults = new Map<FederationPeerId, StoredPeer>();
  private readonly disabledLocal = new Set<FederationPeerId>();
  private adminUrl = '';
  private selfUrlExplicit = false;
  private adminUrlExplicit = false;

  private revisionCounter = 0;
  private syncTimer: ReturnType<typeof setInterval> | undefined;
  private syncPromise: Promise<PeerSummary[]> | undefined;

  constructor(options: FederationDirectoryOptions) {
    const idParsed = federationPeerIdSchema.safeParse(options.id);
    if (!idParsed.success) {
      throw new FederationError(
        `Unknown federation service id "${options.id}". Expected one of ${FEDERATION_PEER_IDS.join(', ')}`,
        'invalid_service_id',
      );
    }
    const token = options.token.trim();
    if (token.length < PEER_TOKEN_MIN_LENGTH) {
      throw new FederationError(
        `Federation token must be at least ${PEER_TOKEN_MIN_LENGTH} characters`,
        'invalid_token',
      );
    }

    this.id = idParsed.data;
    this.dataDir = path.resolve(options.dataDir);
    this.directoryPath = peerDirectoryFilePath(this.dataDir, this.id);
    this.token = token;
    this.currentToken = options.currentToken;
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl;
    this.nowProvider = options.now ?? (() => Date.now());
    this.inviteTtlMs = options.inviteTtlMs ?? DEFAULT_FEDERATION_INVITE_TTL_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_FEDERATION_REQUEST_TIMEOUT_MS;
    this.allowLoopbackRemote = readBooleanEnv(this.env[FEDERATION_ALLOW_LOOPBACK_REMOTE_ENV]);

    this.initSelfUrls(options);
    this.loadPersisted();
    this.importLocalPeers(options.localPeers);
    this.applyLocalDefaults();
    this.invites.splice(0, this.invites.length, ...pruneInvites(this.invites, this.now()));
    if (this.prunePendingPairsNow()) this.persist();

    const interval = resolveSyncInterval(options.syncIntervalMs, this.env);
    if (interval > 0) {
      this.syncTimer = setInterval(() => {
        void this.sync();
      }, interval);
      this.syncTimer.unref?.();
    }
    if (this.peers.size > 0) {
      void this.sync();
    }
  }

  /** Returns credentials for an authenticated backend call. Never exposed to the UI. */
  getPeer(id: string): PeerConnection | undefined {
    return getPeerConnection(this, id);
  }

  /** Resolves a bearer token issued to a paired peer and returns the caller's service id. */
  validatePeerToken(token: string): FederationPeerId | undefined {
    return validatePeerTokenWith(this, token);
  }

  isLocalToken(token: string): boolean {
    return isLocalTokenWith(this, token);
  }

  authenticateRemote(
    token: string,
    peerIdHeader: string | undefined,
    options?: { allowPending?: boolean },
  ): FederationPeerId | undefined {
    return authenticateRemoteWith(this, token, peerIdHeader, options);
  }

  getSelf(): FederationSelf {
    return {
      id: this.id,
      url: this.selfUrl,
      adminUrl: this.adminUrl || this.selfUrl,
    };
  }

  /**
   * Fills missing self URLs from the serving request origin. Explicit env/constructor
   * values always win. Only browser-facing admin requests may fill the console URL.
   */
  setSelfFromOrigin(origin: string, options?: { admin?: boolean }): void {
    let normalized: string;
    try {
      normalized = normalizeFederationUrl(origin, 'request origin');
    } catch {
      return;
    }
    let changed = false;
    if (!this.selfUrlExplicit && this.selfUrl.length === 0) {
      this.selfUrl = normalized;
      changed = true;
    }
    if (options?.admin && !this.adminUrlExplicit && this.adminUrl.length === 0) {
      this.adminUrl = normalized;
      changed = true;
    }
    if (changed) this.persist();
  }

  createInvite(): FederationInvite {
    return createInviteWith(this);
  }

  claimInvite(input: { code: string; peer: PeerIdentity; token: string }): ClaimInviteResult {
    return claimInviteWith(this, input);
  }

  confirmPairing(peerId: FederationPeerId, proof: string): RemoteDirectory {
    const directory = confirmPairingWith(this, peerId, proof);
    this.mediated.delete(peerId);
    void syncPeers(this, peerId);
    return directory;
  }

  async pairWith(input: { code: string; url?: string }): Promise<PeerSummary> {
    const peer = await pairWithWith(this, input);
    this.mediated.delete(peer.id);
    await syncPeers(this);
    const current = this.peers.get(peer.id);
    return current ? this.peerSummary(current) : peer;
  }

  announceFromPeer(
    peerId: FederationPeerId,
    input: { url: string; adminUrl: string },
  ): PeerSummary {
    return announceFromPeer(this, peerId, input);
  }

  updatePeerUrls(
    peerId: FederationPeerId,
    input: { url?: string; adminUrl?: string },
  ): PeerSummary {
    return updatePeerUrls(this, peerId, input);
  }

  async revokePeer(
    peerId: FederationPeerId,
    options?: { notify?: boolean },
  ): Promise<{ revokedId: FederationPeerId; remoteNotified: boolean }> {
    if (this.localDefaults.has(peerId) && this.peers.has(peerId)) {
      this.disabledLocal.add(peerId);
      if (this.peers.get(peerId)?.source === 'env') options = { notify: false };
    }
    try {
      return await revokePeerWith(this, peerId, options);
    } finally {
      clearMediatedPeers(this, peerId);
    }
  }

  /** Removes a peer without calling back (used by an authenticated remote revoke). */
  removePeer(peerId: FederationPeerId): boolean {
    if (this.localDefaults.has(peerId) && this.peers.has(peerId)) this.disabledLocal.add(peerId);
    const removed = removePeerWith(this, peerId);
    clearMediatedPeers(this, peerId);
    return removed;
  }

  /** Refreshes health and trusted URLs for every confirmed peer. */
  sync(): Promise<PeerSummary[]> {
    if (this.syncPromise) return this.syncPromise;
    this.syncPromise = syncPeers(this).finally(() => {
      this.syncPromise = undefined;
    });
    return this.syncPromise;
  }

  private applyLocalDefaults() {
    for (const [id, peer] of this.localDefaults) {
      const saved = this.peers.get(id);
      if (saved?.source === 'pair' && isLoopbackUrl(saved.url) && isLoopbackUrl(peer.url)) {
        const previous = new URL(saved.url);
        const active = new URL(peer.url);
        // Legacy local development used the console port plus 10000 for HTTP requests.
        if (previous.port && Number(previous.port) === Number(active.port) + 10_000) {
          saved.url = peer.url;
          saved.adminUrl = peer.adminUrl;
          saved.revision = this.nextRevision();
          this.persist();
        }
      }
      if (!this.disabledLocal.has(id) && !this.peers.has(id)) {
        this.peers.set(id, { ...peer, revision: this.nextRevision() });
      }
    }
  }

  restoreLocal() {
    this.disabledLocal.clear();
    this.applyLocalDefaults();
    this.persist();
  }

  get localDefaultsAvailable(): boolean {
    for (const id of this.localDefaults.keys()) if (!this.peers.has(id)) return true;
    return false;
  }

  snapshot(): {
    ok: true;
    self: FederationSelf;
    peers: PeerSummary[];
    mediated: MediatedPeer[];
    localDefaultsAvailable: boolean;
  } {
    return {
      ok: true,
      self: this.getSelf(),
      peers: this.snapshotPeers(),
      localDefaultsAvailable: this.localDefaultsAvailable,
      mediated: this.mediatedPeers(),
    };
  }

  snapshotPeers(): PeerSummary[] {
    if (this.prunePendingPairsNow()) this.persist();
    return this.confirmedPeers().map((peer) => this.peerSummary(peer));
  }

  mediatedPeers(): MediatedPeer[] {
    const order = new Map<string, number>(FEDERATION_PEER_IDS.map((id, index) => [id, index]));
    return [...this.mediated.values()].sort((a, b) => {
      const left = order.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const right = order.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      return left === right ? a.id.localeCompare(b.id) : left - right;
    });
  }

  remoteDirectory(): RemoteDirectory {
    const self = this.getSelf();
    return {
      ok: true,
      self: { id: self.id, url: self.url, adminUrl: self.adminUrl },
      peers: this.confirmedIdentities(),
    };
  }

  dispose(): void {
    if (this.syncTimer !== undefined) {
      clearInterval(this.syncTimer);
      this.syncTimer = undefined;
    }
  }

  now(): number {
    return this.nowProvider();
  }

  clientOptions(): FederationClientOptions {
    return {
      selfId: this.id,
      fetchImpl: this.fetchImpl,
      timeoutMs: this.requestTimeoutMs,
    };
  }

  requireIdentity(): PeerIdentity {
    if (this.selfUrl.length === 0) {
      throw new FederationError(
        `Self URL is unknown. Set ${FEDERATION_SELF_URL_ENV} or pair from an HTTP request origin`,
        'self_url_unconfigured',
        400,
      );
    }
    return { id: this.id, url: this.selfUrl, adminUrl: this.adminUrl || this.selfUrl };
  }

  /** Persists pairings and invites to the namespaced directory file. */
  persist(): void {
    const serialize = (entries: Map<string, StoredPeer>) => {
      const peers: PersistedDirectory['peers'] = {};
      for (const [peerId, peer] of entries) {
        if (peer.source !== 'pair') continue;
        if (peer.inboundTokenHash === null || peer.pairedAt === null) continue;
        peers[peerId] = {
          id: peer.id,
          url: peer.url,
          adminUrl: peer.adminUrl,
          token: peer.token,
          ssoKey: peer.ssoKey,
          inboundTokenHash: peer.inboundTokenHash,
          pairedAt: peer.pairedAt,
          confirmed: peer.confirmed,
        };
      }
      return peers;
    };
    writeDirectoryFile(this.directoryPath, {
      version: 1,
      id: this.id,
      self: { url: this.selfUrl, adminUrl: this.adminUrl },
      peers: serialize(this.peers),
      pending: serialize(this.pending),
      disabledLocal: [...this.disabledLocal],
      invites: this.invites,
    });
  }

  nextRevision(): number {
    this.revisionCounter += 1;
    return this.revisionCounter;
  }

  confirmedPeers(): StoredPeer[] {
    const peers = [...this.peers.values()].filter((peer) => peer.confirmed);
    const order = new Map<string, number>(FEDERATION_PEER_IDS.map((id, index) => [id, index]));
    return peers.sort((a, b) => {
      const left = order.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const right = order.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      return left === right ? a.id.localeCompare(b.id) : left - right;
    });
  }

  confirmedIdentities(): PeerIdentity[] {
    return this.confirmedPeers().map((peer) => ({
      id: peer.id,
      url: peer.url,
      adminUrl: peer.adminUrl,
      ...(peer.pairedAt ? { pairedAt: peer.pairedAt } : {}),
    }));
  }

  peerSummary(peer: StoredPeer): PeerSummary {
    return {
      id: peer.id,
      url: peer.url,
      adminUrl: peer.adminUrl,
      source: peer.source,
      status: peer.status,
      checkedAt: peer.checkedAt,
      latencyMs: peer.latencyMs,
      pairedAt: peer.pairedAt,
    };
  }

  private prunePendingPairsNow(): boolean {
    const before = this.peers.size;
    prunePendingPairs(this.peers, this.now());
    return this.peers.size !== before;
  }

  private initSelfUrls(options: FederationDirectoryOptions): void {
    const explicitSelf = options.selfUrl ?? this.env[FEDERATION_SELF_URL_ENV];
    if (explicitSelf !== undefined && explicitSelf.trim().length > 0) {
      this.selfUrl = normalizeFederationUrl(explicitSelf, FEDERATION_SELF_URL_ENV);
      this.selfUrlExplicit = true;
    }
    const explicitAdmin = options.adminUrl ?? this.env[FEDERATION_ADMIN_URL_ENV];
    if (explicitAdmin !== undefined && explicitAdmin.trim().length > 0) {
      this.adminUrl = normalizeFederationUrl(explicitAdmin, FEDERATION_ADMIN_URL_ENV);
      this.adminUrlExplicit = true;
    }
  }

  private loadPersisted(): void {
    const persisted = readDirectoryFile(this.directoryPath, this.id);
    if (!persisted) return;
    for (const id of persisted.disabledLocal ?? []) this.disabledLocal.add(id);
    if (!this.selfUrlExplicit && persisted.self.url && !isLoopbackUrl(persisted.self.url)) {
      this.selfUrl = persisted.self.url;
    }
    if (
      !this.adminUrlExplicit &&
      !this.selfUrlExplicit &&
      persisted.self.adminUrl &&
      !isLoopbackUrl(persisted.self.adminUrl)
    ) {
      this.adminUrl = persisted.self.adminUrl;
    }
    for (const stored of [
      ...Object.values(persisted.peers),
      ...Object.values(persisted.pending ?? {}),
    ]) {
      const peerId = stored.id;
      if (peerId === this.id) continue;
      const destination = stored.confirmed ? this.peers : this.pending;
      destination.set(peerId, {
        ...stored,
        source: 'pair',
        sharedLocalToken: false,
        status: 'unknown',
        checkedAt: null,
        latencyMs: null,
        revision: this.nextRevision(),
      });
    }
    prunePendingPairs(this.pending, this.now());
    this.invites.push(...persisted.invites);
  }

  private importLocalPeers(input: unknown): void {
    const raw =
      input ??
      (this.env[FEDERATION_LOCAL_PEERS_ENV]?.trim().length
        ? this.env[FEDERATION_LOCAL_PEERS_ENV]
        : undefined);
    if (raw === undefined) return;

    let decoded: unknown = raw;
    if (typeof raw === 'string') {
      try {
        decoded = JSON.parse(raw);
      } catch (error) {
        throw new Error(`Invalid ${FEDERATION_LOCAL_PEERS_ENV} JSON`, { cause: error });
      }
    }
    const record = z.record(z.string(), z.unknown()).safeParse(decoded);
    if (!record.success) {
      throw new FederationError(
        `${FEDERATION_LOCAL_PEERS_ENV} must be an object map`,
        'invalid_peers',
      );
    }

    for (const [rawId, rawSeed] of Object.entries(record.data)) {
      const peerId = federationPeerIdSchema.safeParse(rawId);
      if (!peerId.success) {
        throw new FederationError(
          `Unknown peer id "${rawId}" in ${FEDERATION_LOCAL_PEERS_ENV}`,
          'invalid_peer_id',
        );
      }
      if (peerId.data === this.id) {
        const selfSeed = z
          .object({
            url: z.string().trim().min(1),
            adminUrl: z.string().trim().min(1).optional(),
          })
          .safeParse(rawSeed);
        if (!selfSeed.success) {
          throw new FederationError(
            `Invalid self entry for "${rawId}" in ${FEDERATION_LOCAL_PEERS_ENV}`,
            'invalid_peers',
          );
        }
        if (!this.selfUrlExplicit) {
          this.selfUrl = normalizeFederationUrl(selfSeed.data.url, 'self url');
        }
        if (!this.adminUrlExplicit) {
          this.adminUrl =
            selfSeed.data.adminUrl !== undefined
              ? normalizeFederationUrl(selfSeed.data.adminUrl, 'self adminUrl')
              : this.selfUrl;
        }
        continue;
      }

      const seed = peerSeedSchema.safeParse(rawSeed);
      if (!seed.success) {
        throw new FederationError(
          `Invalid peer seed for "${rawId}" in ${FEDERATION_LOCAL_PEERS_ENV}`,
          'invalid_peers',
        );
      }
      const url = normalizeFederationUrl(seed.data.url, 'peer url');
      const adminUrl = normalizeFederationUrl(seed.data.adminUrl ?? seed.data.url, 'peer adminUrl');
      const sharedLocalToken =
        seed.data.sharedLocalToken === true && this.currentToken !== undefined;
      const seedToken = seed.data.token?.trim() ?? '';
      if (!sharedLocalToken && seedToken.length < PEER_TOKEN_MIN_LENGTH) {
        throw new FederationError(
          `Peer seed "${rawId}" requires a token unless sharedLocalToken is enabled`,
          'invalid_peers',
        );
      }
      const ssoKey =
        seed.data.ssoKey ??
        deriveLocalSsoKey(seedToken.length > 0 ? seedToken : (this.currentToken?.() ?? ''));
      if (ssoKey.length === 0) {
        throw new FederationError(`Peer seed "${rawId}" is missing an SSO key`, 'invalid_peers');
      }
      this.localDefaults.set(peerId.data, {
        id: peerId.data,
        url,
        adminUrl,
        token: seedToken,
        ssoKey,
        inboundTokenHash: null,
        pairedAt: null,
        confirmed: true,
        source: 'env',
        sharedLocalToken,
        status: 'unknown',
        checkedAt: null,
        latencyMs: null,
        revision: this.nextRevision(),
      });
    }
  }
}

function readBooleanEnv(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

function resolveSyncInterval(
  explicit: number | undefined,
  env: Record<string, string | undefined>,
): number {
  if (explicit !== undefined) {
    if (!Number.isFinite(explicit) || explicit < 0) {
      throw new FederationError('Sync interval must be a non-negative number', 'invalid_config');
    }
    return explicit;
  }
  const raw = env[FEDERATION_SYNC_INTERVAL_ENV]?.trim();
  if (!raw) return DEFAULT_FEDERATION_SYNC_INTERVAL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new FederationError(
      `${FEDERATION_SYNC_INTERVAL_ENV} must be a non-negative number of milliseconds`,
      'invalid_config',
    );
  }
  return parsed;
}

interface PeerScopeStore {
  readonly directories: Map<string, FederationDirectory>;
  activeId?: string;
}

const peerScopeStorage = new AsyncLocalStorage<PeerScopeStore>();
let defaultDirectory: FederationDirectory | undefined;

function scopedDirectory(): FederationDirectory | undefined {
  const store = peerScopeStorage.getStore();
  if (!store) return undefined;
  if (store.activeId !== undefined) return store.directories.get(store.activeId);
  const first = store.directories.values().next();
  return first.done ? undefined : first.value;
}

function activeDirectory(): FederationDirectory | undefined {
  return peerScopeStorage.getStore() ? scopedDirectory() : defaultDirectory;
}

/**
 * Runs a service startup (and any async work it creates) in an isolated federation
 * scope. Call once per service when multiple services share one process:
 *
 * `runWithPeerScope(() => startMailCollectorServer())`
 *
 * Each scope keeps its own `configurePeers` instance; scopes never share state.
 * Outside any scope the original process-wide singleton behavior is preserved.
 */
export function runWithPeerScope<T>(fn: () => T): T {
  return peerScopeStorage.run({ directories: new Map<string, FederationDirectory>() }, fn);
}

/**
 * Captures the current peer scope for a long-lived handler (notably a `Bun.serve`
 * `fetch` handler) so later requests resolve the same service directory.
 */
export function bindPeerScope<T extends (...args: never[]) => unknown>(handler: T): T {
  return AsyncLocalStorage.bind(handler);
}

/**
 * Initializes the federation directory for the current peer scope, or the
 * process-wide default when called outside any scope.
 */
export function configurePeers(options: {
  id: string;
  dataDir: string;
  token: string;
  currentToken?: () => string;
}): void {
  const directory = new FederationDirectory({
    id: options.id,
    dataDir: options.dataDir,
    token: options.token,
    currentToken: options.currentToken,
    env: process.env,
  });
  const store = peerScopeStorage.getStore();
  if (store) {
    store.directories.get(directory.id)?.dispose();
    store.directories.set(directory.id, directory);
    store.activeId = directory.id;
    return;
  }
  defaultDirectory?.dispose();
  defaultDirectory = directory;
}

/** Returns credentials for an authenticated backend call, or `undefined`. */
export function getPeer(id: string): PeerConnection | undefined {
  return activeDirectory()?.getPeer(id);
}

/**
 * Resolves a bearer token issued to a paired peer. Exported for internal business
 * endpoints that need to identify the calling service explicitly.
 */
export function validatePeerToken(token: string): FederationPeerId | undefined {
  return activeDirectory()?.validatePeerToken(token);
}

export function isPeerToken(token: string): boolean {
  return validatePeerToken(token) !== undefined;
}

/** True when the token matches the local service federation token. */
export function isLocalPeerToken(token: string): boolean {
  return activeDirectory()?.isLocalToken(token) ?? false;
}

export function getActiveFederationDirectory(): FederationDirectory | undefined {
  return activeDirectory();
}

/** Disposes directories in the current scope, or the default singleton outside a scope. */
export function disposePeers(): void {
  const store = peerScopeStorage.getStore();
  if (store) {
    for (const directory of store.directories.values()) directory.dispose();
    store.directories.clear();
    store.activeId = undefined;
    return;
  }
  defaultDirectory?.dispose();
  defaultDirectory = undefined;
}
