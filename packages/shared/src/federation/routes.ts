import type { Context, MiddlewareHandler } from 'hono';
import type { Hono } from 'hono';
import { z } from 'zod';
import { getActiveFederationDirectory, type FederationDirectory } from './directory';
import { recordMediatedPeers } from './lifecycle';
import {
  FederationRemoteError,
  announceRequestSchema,
  pairClaimRequestSchema,
  pairClaimResponseSchema,
  pairConfirmRequestSchema,
} from './protocol';
import {
  FEDERATION_PEER_ID_HEADER,
  FEDERATION_REMOTE_BASE_PATH,
  FederationError,
  federationPeerIdSchema,
  type FederationPeerId,
} from './types';

const pairBodySchema = z.object({
  code: z.string().trim().min(8).max(4096),
  url: z.string().trim().min(1).max(2048).optional(),
});

const updatePeerBodySchema = z
  .object({
    url: z.string().trim().min(1).max(2048).optional(),
    adminUrl: z.string().trim().min(1).max(2048).optional(),
  })
  .refine((value) => value.url !== undefined || value.adminUrl !== undefined, {
    error: 'Provide url or adminUrl',
  });

type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 500 | 502 | 503;

const requestPeerStore = new WeakMap<Request, FederationPeerId>();

function errorStatus(status: number): ErrorStatus {
  switch (status) {
    case 401:
    case 403:
    case 404:
    case 409:
    case 500:
    case 502:
    case 503:
      return status;
    default:
      return 400;
  }
}

function handleError(c: Context, error: unknown): Response {
  if (error instanceof FederationError) {
    return c.json({ ok: false, error: error.message, code: error.code }, errorStatus(error.status));
  }
  if (error instanceof FederationRemoteError) {
    return c.json(
      { ok: false, error: error.message, code: error.code },
      error.status === 409 ? 409 : error.status >= 500 ? 502 : 400,
    );
  }
  throw error;
}

async function readJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

function requestOrigin(c: Context): string {
  return new URL(c.req.url).origin;
}

function requireDirectory(): FederationDirectory {
  const directory = getActiveFederationDirectory();
  if (!directory) {
    throw new FederationError(
      'Federation is not configured. Call configurePeers() at startup.',
      'not_configured',
      503,
    );
  }
  return directory;
}

function parsePeerId(raw: string | undefined): FederationPeerId {
  const parsed = federationPeerIdSchema.safeParse(raw);
  if (!parsed.success) {
    throw new FederationError('Unknown peer id', 'invalid_peer_id', 400);
  }
  return parsed.data;
}

function createRemoteAuth(
  resolve: () => FederationDirectory,
  options?: { allowPending?: boolean },
): MiddlewareHandler {
  return async (c, next) => {
    const directory = resolve();
    if (!directory) {
      return c.json({ ok: false, error: 'Federation is not configured' }, 503);
    }
    const authHeader = c.req.header('authorization');
    const token = /^Bearer ([^\s]+)$/i.exec(authHeader ?? '')?.[1];
    if (!token) {
      c.header('WWW-Authenticate', 'Bearer realm="federation"');
      return c.json({ ok: false, error: 'Unauthorized' }, 401);
    }
    const peerId = directory.authenticateRemote(
      token,
      c.req.header(FEDERATION_PEER_ID_HEADER),
      options,
    );
    if (!peerId) {
      c.header('WWW-Authenticate', 'Bearer realm="federation"');
      return c.json({ ok: false, error: 'Unauthorized' }, 401);
    }
    requestPeerStore.set(c.req.raw, peerId);
    await next();
    return;
  };
}

function remotePeerId(c: Context): FederationPeerId {
  const peerId = requestPeerStore.get(c.req.raw);
  if (!peerId) {
    throw new FederationError('Unauthorized', 'unauthorized', 401);
  }
  return peerId;
}

/**
 * Registers the reciprocal federation protocol and the session-authenticated admin API.
 *
 * Remote protocol routes live under `/internal/federation/v1` so they are outside
 * the services' `/api/*` session guards and can authenticate with per-peer tokens.
 * Admin routes live under `/api/federation/*` and use the supplied session middleware.
 */
export function registerPeerRoutes(app: Hono, requireSession: MiddlewareHandler): void {
  registerPeerRoutesWithDirectory(app, requireSession);
}

/**
 * Lower-level variant used by tests (and advanced launchers) that own a directory
 * instance directly instead of the process-wide `configurePeers` singleton.
 */
export function registerPeerRoutesWithDirectory(
  app: Hono,
  requireSession: MiddlewareHandler,
  directory?: FederationDirectory,
): void {
  const resolve = (): FederationDirectory => directory ?? requireDirectory();
  const remoteAuth = createRemoteAuth(resolve);
  const pendingPairingAuth = createRemoteAuth(resolve, { allowPending: true });

  app.post(`${FEDERATION_REMOTE_BASE_PATH}/pair/claim`, async (c) => {
    try {
      const parsed = pairClaimRequestSchema.safeParse(await readJsonBody(c));
      if (!parsed.success) {
        return c.json(
          { ok: false, error: 'Invalid pairing payload', code: 'invalid_payload' },
          400,
        );
      }
      const result = resolve().claimInvite(parsed.data);
      pairClaimResponseSchema.parse(result);
      return c.json(result);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post(`${FEDERATION_REMOTE_BASE_PATH}/pair/confirm`, pendingPairingAuth, async (c) => {
    try {
      const peerId = remotePeerId(c);
      const parsed = pairConfirmRequestSchema.safeParse(await readJsonBody(c));
      if (!parsed.success) {
        return c.json(
          { ok: false, error: 'Invalid confirmation payload', code: 'invalid_payload' },
          400,
        );
      }
      const current = resolve();
      current.setSelfFromOrigin(requestOrigin(c));
      return c.json(current.confirmPairing(peerId, parsed.data.proof));
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.get(`${FEDERATION_REMOTE_BASE_PATH}/directory`, remoteAuth, (c) => {
    try {
      const current = resolve();
      current.setSelfFromOrigin(requestOrigin(c));
      return c.json(current.remoteDirectory());
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post(`${FEDERATION_REMOTE_BASE_PATH}/announce`, remoteAuth, async (c) => {
    try {
      const peerId = remotePeerId(c);
      const parsed = announceRequestSchema.safeParse(await readJsonBody(c));
      if (!parsed.success) {
        return c.json(
          { ok: false, error: 'Invalid announce payload', code: 'invalid_payload' },
          400,
        );
      }
      const current = resolve();
      current.setSelfFromOrigin(requestOrigin(c));
      current.announceFromPeer(peerId, parsed.data);
      if (parsed.data.peers)
        recordMediatedPeers(current, peerId, {
          ok: true,
          self: { id: peerId, url: parsed.data.url, adminUrl: parsed.data.adminUrl },
          peers: parsed.data.peers,
        });
      return c.json(current.remoteDirectory());
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post(`${FEDERATION_REMOTE_BASE_PATH}/revoke`, remoteAuth, (c) => {
    try {
      const peerId = remotePeerId(c);
      resolve().removePeer(peerId);
      return c.json({ ok: true, revokedId: peerId });
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.use('/api/federation/*', requireSession);

  app.get('/api/federation/directory', (c) => {
    try {
      const current = resolve();
      current.setSelfFromOrigin(requestOrigin(c), { admin: true });
      return c.json(current.snapshot());
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post('/api/federation/invites', (c) => {
    try {
      const current = resolve();
      current.setSelfFromOrigin(requestOrigin(c), { admin: true });
      return c.json({ ok: true, invite: current.createInvite() });
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post('/api/federation/pair', async (c) => {
    try {
      const current = resolve();
      current.setSelfFromOrigin(requestOrigin(c), { admin: true });
      const parsed = pairBodySchema.safeParse(await readJsonBody(c));
      if (!parsed.success) {
        return c.json(
          {
            ok: false,
            error: parsed.error.issues.map((issue) => issue.message).join('; '),
            code: 'invalid_payload',
          },
          400,
        );
      }
      const peer = await current.pairWith(parsed.data);
      return c.json({ ok: true, peer, peers: current.snapshotPeers() });
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.patch('/api/federation/peers/:id', async (c) => {
    try {
      const peerId = parsePeerId(c.req.param('id'));
      const parsed = updatePeerBodySchema.safeParse(await readJsonBody(c));
      if (!parsed.success) {
        return c.json(
          { ok: false, error: 'Invalid peer update payload', code: 'invalid_payload' },
          400,
        );
      }
      const peer = resolve().updatePeerUrls(peerId, parsed.data);
      return c.json({ ok: true, peer });
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post('/api/federation/peers/:id/revoke', async (c) => {
    try {
      const peerId = parsePeerId(c.req.param('id'));
      const result = await resolve().revokePeer(peerId, { notify: true });
      return c.json({ ok: true, ...result });
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post('/api/federation/restore-local', (c) => {
    try {
      resolve().restoreLocal();
      return c.json({ ok: true });
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post('/api/federation/sync', async (c) => {
    try {
      const peers = await resolve().sync();
      return c.json({
        ok: true,
        peers,
        localDefaultsAvailable: resolve().localDefaultsAvailable,
      });
    } catch (error) {
      return handleError(c, error);
    }
  });
}
