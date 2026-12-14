/** Reachability of a trusted module as reported by the federation directory. */
export type ModulePeerStatus = 'online' | 'offline' | 'unknown';

/** How this module learned about a peer: local bootstrap (`env`/`file`) or a completed remote pairing. */
export type ModulePeerSource = 'pair' | 'env' | 'file';

/**
 * One trusted module. `url` is the internal service origin used server-to-server;
 * `adminUrl` is the browser-facing origin used for navigation and SSO handoff.
 */
export interface ModulePeer {
  id: string;
  label?: string;
  url: string;
  adminUrl: string;
  status?: ModulePeerStatus;
  source?: ModulePeerSource;
  /** Set when this module is reachable through one directly paired broker (never direct trust). */
  via?: string;
  pairedAt?: string | null;
  checkedAt?: string | null;
  latencyMs?: number | null;
}

/** Session-authenticated snapshot of the trusted module directory. */
export interface ModuleDirectory {
  self: ModulePeer;
  peers: ModulePeer[];
  /** One-hop navigation hints learned through a paired broker; not trusted peers. */
  mediated?: ModulePeer[];
  /** True when this installation has local modules disabled and can restore the defaults. */
  localDefaultsAvailable?: boolean;
  updatedAt?: string | null;
}

/** One-time remote pairing invite; `code` can be entered on either side. */
export interface ModuleInvite {
  code: string;
  expiresAt: string;
  url?: string;
  adminUrl?: string;
}

export interface ModulePeerPairResult {
  peer: ModulePeer;
}
