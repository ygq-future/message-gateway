import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { federationPeerIdSchema, type FederationPeerId } from './types';

export const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
export const MAX_INVITES = 16;
export const PENDING_PAIR_TTL_MS = 60 * 60 * 1000;

const storedPeerSchema = z.object({
  id: federationPeerIdSchema,
  url: z.string().min(1).max(2048),
  adminUrl: z.string().min(1).max(2048),
  token: z.string().min(8).max(1024),
  ssoKey: z.string().min(8).max(1024),
  inboundTokenHash: z.string().regex(SHA256_HEX_RE),
  pairedAt: z.iso.datetime({ offset: true }),
  confirmed: z.boolean(),
});

const storedInviteSchema = z.object({
  codeHash: z.string().regex(SHA256_HEX_RE),
  createdAt: z.iso.datetime({ offset: true }),
  expiresAt: z.iso.datetime({ offset: true }),
  usedAt: z.iso.datetime({ offset: true }).nullable(),
  url: z.string(),
  adminUrl: z.string(),
});

const persistedDirectorySchema = z.object({
  version: z.literal(1),
  id: federationPeerIdSchema,
  self: z.object({ url: z.string(), adminUrl: z.string() }),
  peers: z.record(z.string(), storedPeerSchema),
  pending: z.record(z.string(), storedPeerSchema).optional(),
  invites: z.array(storedInviteSchema).default([]),
  disabledLocal: z.array(federationPeerIdSchema).optional(),
});

export interface StoredPeer {
  id: FederationPeerId;
  url: string;
  adminUrl: string;
  token: string;
  ssoKey: string;
  inboundTokenHash: string | null;
  pairedAt: string | null;
  confirmed: boolean;
  source: 'pair' | 'env';
  /** Env peer whose token follows the service's live local token rotation. */
  sharedLocalToken: boolean;
  status: 'online' | 'offline' | 'unknown';
  checkedAt: string | null;
  latencyMs: number | null;
  revision: number;
}

export type StoredInvite = z.infer<typeof storedInviteSchema>;

export interface PersistedDirectory {
  version: 1;
  id: FederationPeerId;
  self: { url: string; adminUrl: string };
  peers: Record<string, z.infer<typeof storedPeerSchema>>;
  pending?: Record<string, z.infer<typeof storedPeerSchema>>;
  invites: StoredInvite[];
  disabledLocal?: FederationPeerId[];
}

/** Reads and validates the service-namespaced federation directory file. */
export function readDirectoryFile(
  filePath: string,
  id: FederationPeerId,
): PersistedDirectory | undefined {
  if (!existsSync(filePath)) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Failed to parse federation directory at ${filePath}`, { cause: error });
  }
  const parsed = persistedDirectorySchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid federation directory at ${filePath}: ${parsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ')}`,
    );
  }
  if (parsed.data.id !== id) {
    throw new Error(
      `Federation directory at ${filePath} belongs to "${parsed.data.id}", expected "${id}"`,
    );
  }
  return parsed.data;
}

/** Serializes and atomically replaces the service directory file with owner-only permissions. */
export function writeDirectoryFile(filePath: string, payload: PersistedDirectory): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  renameSync(tempPath, filePath);
}

/** Drops used or expired one-time invites, keeping only the most recent pending codes. */
export function pruneInvites(invites: StoredInvite[], nowMs: number): StoredInvite[] {
  const pending = invites.filter(
    (invite) =>
      invite.usedAt === null &&
      !Number.isNaN(Date.parse(invite.expiresAt)) &&
      Date.parse(invite.expiresAt) > nowMs,
  );
  return pending.slice(-MAX_INVITES);
}

/** Drops reciprocal pairings that were never confirmed within the pairing window. */
export function prunePendingPairs(peers: Map<string, StoredPeer>, nowMs: number): void {
  for (const [peerId, peer] of peers) {
    if (peer.source !== 'pair' || peer.confirmed || peer.pairedAt === null) continue;
    if (Date.parse(peer.pairedAt) > nowMs - PENDING_PAIR_TTL_MS) continue;
    peers.delete(peerId);
  }
}
