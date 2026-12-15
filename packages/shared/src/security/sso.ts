import { DEFAULT_SESSION_TTL_SECONDS } from '../defaults';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { RuntimeSecrets } from '../runtime/bootstrap';
import { constantTimeEqual } from './crypto';
import {
  createSessionAuthMiddleware,
  getAdminSession,
  issueSessionToken,
  registerAdminAuthRoutes,
} from './auth';

import {
  FEDERATION_PEER_IDS as modules,
  federationPeerIdSchema as moduleId,
  normalizeFederationUrl,
  type FederationPeerId as ModuleId,
  type PeerConnection,
} from '../federation/types';

const grantLifetimeMs = 30_000;
const pathSchema = z
  .string()
  .max(128)
  .regex(/^\/[a-zA-Z0-9_-]*$/);
const startSchema = z.object({ target: moduleId, path: pathSchema.default('/') });
const grantCodeSchema = z.string().regex(/^[\w-]{43}$/);
const brokeredGrantSchema = z.object({
  code: grantCodeSchema,
  target: moduleId,
  adminUrl: z.string().trim().min(1).max(2048),
});
const messageSchema = z.object({
  from: moduleId,
  to: moduleId,
  nonce: z.uuid(),
  time: z.number().int(),
  action: z.discriminatedUnion('type', [
    z.object({
      type: z.literal('login'),
      path: pathSchema,
      exp: z.number().int().positive(),
      /** A source console asks a directly paired console to resolve this target for it. */
      target: moduleId.optional(),
    }),
    z.object({ type: z.literal('logout'), relay: z.boolean().optional() }),
  ]),
});
type Action = z.infer<typeof messageSchema>['action'];
type Peer = Pick<PeerConnection, 'url' | 'adminUrl' | 'ssoKey'>;
interface ConsoleOptions {
  id: ModuleId;
  provider: RuntimeSecrets;
  now: () => number;
  cookieSecure?: boolean;
  getPeer: (id: string) => Peer | undefined;
  request?: (url: string, init: RequestInit) => Promise<Response>;
}
function mac(key: string, text: string) {
  return createHmac('sha256', key).update(text).digest('base64url');
}
export function consoleSessionSecret(secret: string, id: ModuleId, epoch = '') {
  return mac(secret, `mg/session/${id}/${epoch}`);
}
function peerSubject(id: string, peer: Peer) {
  return `peer:${id}:${mac(peer.ssoKey, `mg/subject/${id}`)}`;
}

/** Each console owns its session signing scope, even when local services share credentials. */
export function registerConsoleAuth(app: Hono, options: ConsoleOptions) {
  const { id, provider, now, getPeer, request = fetch } = options;
  const cookieName = `mg_session_${id}`;
  const epochFile = join(provider.dataDir, `.${id}.session-epoch`);
  let signingKey = consoleSessionSecret(
    provider.sessionSecret,
    id,
    existsSync(epochFile) ? readFileSync(epochFile, 'utf8') : '',
  );
  const secret = () => signingKey;
  const acceptsSubject = (subject: string) => {
    if (subject === 'admin') return true;
    const issuer = subject.split(':')[1] ?? '';
    const peer = getPeer(issuer);
    return Boolean(peer && constantTimeEqual(subject, peerSubject(issuer, peer)));
  };
  const requireSession = createSessionAuthMiddleware({ secret, cookieName, now, acceptsSubject });
  const seen = new Map<string, number>();
  const grants = new Map<
    string,
    {
      from: ModuleId;
      subject: string;
      expires: number;
      path: string;
      exp: number;
    }
  >();
  function revoke() {
    const next = crypto.randomUUID();
    mkdirSync(provider.dataDir, { recursive: true });
    const tmp = `${epochFile}.${next}`;
    writeFileSync(tmp, next, { mode: 0o600 });
    renameSync(tmp, epochFile);
    signingKey = consoleSessionSecret(provider.sessionSecret, id, next);
    grants.clear();
  }
  function prune(time: number) {
    for (const [key, expires] of seen) if (expires <= time) seen.delete(key);
    for (const [code, grant] of grants) if (grant.expires <= time) grants.delete(code);
  }
  async function notify(to: ModuleId, peer: Peer, action: Action) {
    const body = JSON.stringify({ from: id, to, nonce: crypto.randomUUID(), time: now(), action });
    return request(`${peer.url}/internal/v1/sso`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(action.type === 'logout' && action.relay ? 11000 : 5000),
      headers: { 'content-type': 'application/json', 'x-mg-signature': mac(peer.ssoKey, body) },
      body,
    });
  }
  async function signOutPeers(targets: ModuleId[], relay: boolean) {
    const results = await Promise.allSettled(
      targets.map(async (target) => {
        const peer = getPeer(target);
        if (!peer) return [target];
        const response = await notify(target, peer, { type: 'logout', relay });
        if (!response.ok) return [target];
        return z.object({ unreachable: z.array(moduleId).default([]) }).parse(await response.json())
          .unreachable;
      }),
    );
    return targets.flatMap((target, index) => {
      const result = results[index];
      return result?.status === 'fulfilled' ? result.value : [target];
    });
  }
  // The handoff is the only cross-origin browser POST. Pairing and logout belong to the admin SPA.
  app.use('/api/*', async (c, next) => {
    const site = c.req.header('sec-fetch-site');
    if (
      c.req.method !== 'GET' &&
      site &&
      site !== 'same-origin' &&
      site !== 'none' &&
      c.req.path !== '/api/sso/finish'
    ) {
      return c.json({ ok: false, error: 'Cross-origin admin request' }, 403);
    }
    return next();
  });
  registerAdminAuthRoutes(app, {
    provider,
    cookieName,
    sessionSecret: secret,
    now,
    cookieSecure: options.cookieSecure,
    acceptsSubject,
  });
  app.post('/internal/v1/sso', async (c) => {
    const raw = await c.req.text();
    if (raw.length > 2048) return c.json({ ok: false }, 413);
    const parsed = messageSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false }, 400);
    const { from, to, nonce, time, action } = parsed.data;
    const peer = getPeer(from);
    const current = now();
    if (
      !peer ||
      from === id ||
      to !== id ||
      Math.abs(current - time) >= grantLifetimeMs ||
      !constantTimeEqual(mac(peer.ssoKey, raw), c.req.header('x-mg-signature') ?? '')
    )
      return c.json({ ok: false }, 403);
    prune(current);
    if (seen.has(nonce)) return c.json({ ok: false }, 409);
    seen.set(nonce, time + grantLifetimeMs);
    if (action.type === 'logout') {
      revoke();
      const onward = action.relay
        ? modules.filter((target) => target !== id && target !== from && getPeer(target))
        : [];
      return c.json({ ok: true, unreachable: await signOutPeers(onward, false) });
    }
    if (action.target !== undefined) {
      // A directly paired source asks a common broker to open one hop into a different console.
      // Only a confirmed direct peer can be brokered; this never learns or stores an indirect pairing.
      if (action.target === id || action.target === from) return c.json({ ok: false }, 403);
      const target = getPeer(action.target);
      if (!target) return c.json({ ok: false, error: 'Target module not paired' }, 403);
      let response: Response;
      try {
        response = await notify(action.target, target, {
          type: 'login',
          path: action.path,
          exp: action.exp,
        });
      } catch {
        return c.json({ ok: false, error: 'Target module unavailable' }, 502);
      }
      if (!response.ok) return c.json({ ok: false, error: 'Target rejected sign-in' }, 502);
      try {
        const { code } = z.object({ code: grantCodeSchema }).parse(await response.json());
        c.header('Cache-Control', 'no-store');
        return c.json({ ok: true, code, target: action.target, adminUrl: target.adminUrl });
      } catch {
        return c.json({ ok: false, error: 'Target returned an invalid grant' }, 502);
      }
    }
    const code = randomBytes(32).toString('base64url');
    grants.set(code, {
      from,
      subject: peerSubject(from, peer),
      expires: current + grantLifetimeMs,
      path: action.path,
      exp: action.exp,
    });
    c.header('Cache-Control', 'no-store');
    return c.json({ code });
  });
  app.post('/api/sso/start', requireSession, async (c) => {
    const parsed = startSchema.safeParse(await c.req.json().catch(() => null));
    const session = getAdminSession(c);
    if (!parsed.success || !session || parsed.data.target === id)
      return c.json({ ok: false, error: 'Invalid target' }, 400);
    const { target, path } = parsed.data;
    const direct = getPeer(target);
    if (direct) {
      try {
        const response = await notify(target, direct, { type: 'login', path, exp: session.exp });
        if (!response.ok) return c.json({ ok: false, error: 'Module rejected sign-in' }, 502);
        const { code } = z.object({ code: grantCodeSchema }).parse(await response.json());
        c.header('Cache-Control', 'no-store');
        return c.json({ ok: true, url: `${direct.adminUrl}/api/sso/finish`, code });
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        return c.json({ ok: false, error: 'Module unavailable' }, 502);
      }
    }

    // Not directly paired: broker one hop through any directly paired console. The broker
    // only forwards to a console it directly trusts, and the target caps the session lifetime.
    const brokers = modules.flatMap((candidate) => {
      if (candidate === id || candidate === target) return [];
      const peer = getPeer(candidate);
      return peer ? [{ candidate, peer }] : [];
    });
    if (brokers.length === 0) return c.json({ ok: false, error: 'Module not paired' }, 403);
    let unavailable = false;
    for (const broker of brokers) {
      try {
        const response = await notify(broker.candidate, broker.peer, {
          type: 'login',
          path,
          exp: session.exp,
          target,
        });
        if (response.status === 403) continue;
        if (!response.ok) {
          unavailable = true;
          continue;
        }
        const grant = brokeredGrantSchema.parse(await response.json());
        if (grant.target !== target) {
          unavailable = true;
          continue;
        }
        const adminUrl = normalizeFederationUrl(grant.adminUrl, 'target adminUrl');
        c.header('Cache-Control', 'no-store');
        return c.json({ ok: true, url: `${adminUrl}/api/sso/finish`, code: grant.code });
      } catch {
        unavailable = true;
      }
    }
    return unavailable
      ? c.json({ ok: false, error: 'Module unavailable' }, 502)
      : c.json({ ok: false, error: 'Module not paired' }, 403);
  });
  app.post('/api/sso/finish', async (c) => {
    const code = (await c.req.parseBody()).code;
    const grant = typeof code === 'string' ? grants.get(code) : undefined;
    if (!grant || typeof code !== 'string')
      return c.json({ ok: false, error: 'Invalid grant' }, 403);
    grants.delete(code);
    const current = now();
    // Indirect grants never extend the source session, and their target sessions are short-lived.
    const ttlSeconds = Math.min(
      DEFAULT_SESSION_TTL_SECONDS,
      grant.exp - Math.floor(current / 1000),
    );
    const peer = getPeer(grant.from);
    if (
      grant.expires <= current ||
      ttlSeconds <= 0 ||
      !peer ||
      grant.subject !== peerSubject(grant.from, peer)
    )
      return c.json({ ok: false, error: 'Expired grant' }, 403);
    const { token } = issueSessionToken(secret(), {
      nowMs: current,
      ttlSeconds,
      subject: grant.subject,
    });
    setCookie(c, cookieName, token, {
      path: '/',
      sameSite: 'Lax',
      httpOnly: true,
      maxAge: ttlSeconds,
      secure:
        options.cookieSecure ||
        c.req.url.startsWith('https://') ||
        peer.adminUrl.startsWith('https://'),
    });
    c.header('Cache-Control', 'no-store');
    return c.redirect(grant.path, 303);
  });
  app.post('/api/sso/logout', requireSession, async (c) => {
    revoke();
    deleteCookie(c, cookieName, { path: '/' });
    const targets = modules.filter((target) => target !== id && getPeer(target));
    return c.json({ ok: true, unreachable: await signOutPeers(targets, targets.length === 1) });
  });
  return requireSession;
}
