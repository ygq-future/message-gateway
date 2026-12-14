import { constantTimeEqual } from '../security/crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { validatePeerToken } from './directory';
import type { FederationPeerId } from './types';

export interface PeerAuthMiddlewareOptions {
  /** Existing local/internal token that must keep working for legacy callers. */
  localToken: string | (() => string);
  /** Optional explicit caller scoping for hashed per-peer tokens. */
  expectedPeerIds?: FederationPeerId | readonly FederationPeerId[];
  realm?: string;
}

const requestPeerStore = new WeakMap<Request, FederationPeerId>();

/** Returns the paired caller identity verified by `createPeerAuthMiddleware`. */
export function getRequestPeerId(c: Context): FederationPeerId | undefined {
  return requestPeerStore.get(c.req.raw);
}

/**
 * Authenticates inbound business API calls with either the local internal token
 * (legacy) or a bearer token issued to a paired federation peer. Per-peer tokens
 * are matched against stored SHA-256 hashes and can be scoped to explicit callers.
 */
export function createPeerAuthMiddleware(options: PeerAuthMiddlewareOptions): MiddlewareHandler {
  const expected =
    options.expectedPeerIds === undefined
      ? undefined
      : new Set<FederationPeerId>(
          typeof options.expectedPeerIds === 'string'
            ? [options.expectedPeerIds]
            : options.expectedPeerIds,
        );
  const realm = options.realm ?? 'internal-api';

  return async (c, next) => {
    const authHeader = c.req.header('authorization');
    const provided = /^Bearer ([^\s]+)$/i.exec(authHeader ?? '')?.[1];
    if (!provided) {
      c.header('WWW-Authenticate', `Bearer realm="${realm}"`);
      return c.json({ ok: false, error: 'Unauthorized' }, 401);
    }

    const localToken =
      typeof options.localToken === 'function' ? options.localToken() : options.localToken;
    if (localToken.trim().length > 0 && constantTimeEqual(provided, localToken)) {
      await next();
      return;
    }

    const peerId = validatePeerToken(provided);
    if (peerId === undefined) {
      c.header('WWW-Authenticate', `Bearer realm="${realm}"`);
      return c.json({ ok: false, error: 'Unauthorized' }, 401);
    }
    if (expected !== undefined && !expected.has(peerId)) {
      return c.json({ ok: false, error: 'Forbidden' }, 403);
    }
    requestPeerStore.set(c.req.raw, peerId);
    await next();
    return;
  };
}
