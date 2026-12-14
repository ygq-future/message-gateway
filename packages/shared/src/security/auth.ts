import { createHmac } from 'node:crypto';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { constantTimeEqual } from './crypto';

export const DEFAULT_SESSION_COOKIE_NAME = 'mg_session';
export const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
export const MIN_ADMIN_PASSWORD_LENGTH = 8;

export class AdminSetupConflictError extends Error {
  constructor(message = 'Admin password is already configured') {
    super(message);
    this.name = 'AdminSetupConflictError';
  }
}

export class InvalidCredentialsError extends Error {
  constructor(message = 'Invalid credentials') {
    super(message);
    this.name = 'InvalidCredentialsError';
  }
}

const MAX_IAT_FUTURE_SKEW_SECONDS = 60;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

const sessionPayloadSchema = z.object({
  sub: z.string().min(1),
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
});
export type AdminSession = z.infer<typeof sessionPayloadSchema>;

export type SessionVerifyResult =
  | { ok: true; session: AdminSession }
  | { ok: false; reason: 'missing_secret' | 'malformed' | 'invalid_signature' | 'expired' };

const requestSessionStore = new WeakMap<Request, AdminSession>();

/**
 * Signs an admin session payload using HMAC-SHA256 (`<payload_b64url>.<signature_b64url>`).
 */
export function signSessionToken(session: AdminSession, secret: string): string {
  if (secret.trim().length === 0) {
    throw new Error('Session signing secret must not be empty');
  }
  const validated = sessionPayloadSchema.parse(session);
  const payloadB64 = Buffer.from(JSON.stringify(validated), 'utf8').toString('base64url');
  const sigB64 = createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

/**
 * Creates a fresh signed session token valid for `ttlSeconds` starting at `nowMs`.
 */
export function issueSessionToken(
  secret: string,
  options?: { subject?: string; ttlSeconds?: number; nowMs?: number },
): { token: string; session: AdminSession } {
  const nowSec = Math.floor((options?.nowMs ?? Date.now()) / 1000);
  const ttl = options?.ttlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl <= 0) {
    throw new Error('Session TTL must be a positive integer number of seconds');
  }
  const session: AdminSession = {
    sub: options?.subject ?? 'admin',
    iat: nowSec,
    exp: nowSec + ttl,
  };
  return { token: signSessionToken(session, secret), session };
}

/**
 * Verifies a signed HMAC-SHA256 session cookie token in constant time and enforces expiration.
 */
export function verifySessionToken(
  token: string,
  secret: string,
  nowMs = Date.now(),
): SessionVerifyResult {
  if (secret.trim().length === 0) {
    return { ok: false, reason: 'missing_secret' };
  }
  const parts = token.split('.');
  if (parts.length !== 2) {
    return { ok: false, reason: 'malformed' };
  }
  const [payloadB64, providedSig] = parts;
  if (
    !payloadB64 ||
    !providedSig ||
    !BASE64URL_RE.test(payloadB64) ||
    !BASE64URL_RE.test(providedSig)
  ) {
    return { ok: false, reason: 'malformed' };
  }

  const expectedSig = createHmac('sha256', secret).update(payloadB64).digest('base64url');
  if (!constantTimeEqual(providedSig, expectedSig)) {
    return { ok: false, reason: 'invalid_signature' };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  const parsed = sessionPayloadSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return { ok: false, reason: 'malformed' };
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (parsed.data.exp <= nowSec || parsed.data.iat > nowSec + MAX_IAT_FUTURE_SKEW_SECONDS) {
    return { ok: false, reason: 'expired' };
  }

  return { ok: true, session: parsed.data };
}

/**
 * Returns the authenticated `AdminSession` attached by `createSessionAuthMiddleware`, if present.
 */
export function getAdminSession(c: Context): AdminSession | undefined {
  return requestSessionStore.get(c.req.raw);
}

export interface BearerAuthMiddlewareOptions {
  /** Expected `INTERNAL_API_TOKEN` value or getter. */
  token: string | (() => string);
  /** Optional HTTP WWW-Authenticate realm label. */
  realm?: string;
}

/**
 * Hono middleware enforcing constant-time `Authorization: Bearer <INTERNAL_API_TOKEN>`.
 */
export function createBearerAuthMiddleware(
  options: BearerAuthMiddlewareOptions,
): MiddlewareHandler {
  const realm = options.realm ?? 'internal-api';

  return async (c, next) => {
    const expectedToken = typeof options.token === 'function' ? options.token() : options.token;
    if (expectedToken.trim().length === 0) {
      c.header('WWW-Authenticate', `Bearer realm="${realm}"`);
      return c.json({ ok: false, error: 'Unauthorized' }, 401);
    }

    const authHeader = c.req.header('authorization');
    if (!authHeader) {
      c.header('WWW-Authenticate', `Bearer realm="${realm}"`);
      return c.json({ ok: false, error: 'Unauthorized' }, 401);
    }

    const match = /^Bearer ([^\s]+)$/i.exec(authHeader);
    const providedToken = match?.[1];
    if (!providedToken || !constantTimeEqual(providedToken, expectedToken)) {
      c.header('WWW-Authenticate', `Bearer realm="${realm}"`);
      return c.json({ ok: false, error: 'Unauthorized' }, 401);
    }

    await next();
    return;
  };
}

export interface SessionAuthMiddlewareOptions {
  acceptsSubject?: (subject: string) => boolean;
  /** HMAC-SHA256 signing secret (`SESSION_SECRET`) or dynamic getter. */
  secret: string | (() => string);
  /** Cookie name. Defaults to `'mg_session'`. */
  cookieName?: string;
  /** Optional clock provider for deterministic tests. */
  now?: () => number;
}

/**
 * Hono middleware enforcing signed `HttpOnly; SameSite=Lax` admin session cookies.
 */
export function createSessionAuthMiddleware(
  options: SessionAuthMiddlewareOptions,
): MiddlewareHandler {
  const cookieName = options.cookieName ?? DEFAULT_SESSION_COOKIE_NAME;

  return async (c, next) => {
    const cookieValue = getCookie(c, cookieName);
    if (!cookieValue) {
      return c.json({ ok: false, error: 'Unauthorized' }, 401);
    }
    const secret = typeof options.secret === 'function' ? options.secret() : options.secret;
    const result = verifySessionToken(cookieValue, secret, options.now?.() ?? Date.now());
    if (!result.ok || options.acceptsSubject?.(result.session.sub) === false) {
      return c.json({ ok: false, error: 'Unauthorized' }, 401);
    }
    requestSessionStore.set(c.req.raw, result.session);
    await next();
    return;
  };
}

export interface AdminAuthProvider {
  readonly mode: 'production' | 'local';
  readonly sessionSecret: string;
  readonly needsPasswordSetup: boolean;
  verifyAdminPassword(candidate: string): Promise<boolean>;
  setupAdminPassword?(newPassword: string): Promise<void>;
  changeAdminPassword?(currentPassword: string, newPassword: string): Promise<void>;
}

export interface AdminAuthRoutesOptions {
  provider: AdminAuthProvider;
  sessionSecret?: () => string;
  acceptsSubject?: (subject: string) => boolean;
  /** Route prefix. Defaults to `'/api/auth'`. */
  basePath?: string;
  /** Session cookie name. Defaults to `'mg_session'`. */
  cookieName?: string;
  /** Session lifetime in seconds. Defaults to 7 days. */
  ttlSeconds?: number;
  /** Sets the `Secure` cookie attribute when served over HTTPS. Defaults to `false` for local LAN admin ports. */
  cookieSecure?: boolean;
  /** Optional clock provider for deterministic tests. */
  now?: () => number;
}

const passwordBodySchema = z.object({
  password: z.string().min(1),
});

const setupPasswordBodySchema = z.object({
  password: z.string().min(MIN_ADMIN_PASSWORD_LENGTH),
});

const changePasswordBodySchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(MIN_ADMIN_PASSWORD_LENGTH),
});

async function readJsonBody(c: Context): Promise<{ ok: true; data: unknown } | { ok: false }> {
  try {
    return { ok: true, data: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

/**
 * Registers standardized admin authentication endpoints on a Hono admin server:
 * - `GET  <basePath>/status`
 * - `POST <basePath>/setup` (first-run local admin password setup)
 * - `POST <basePath>/login`
 * - `POST <basePath>/logout`
 * - `POST <basePath>/change-password` (requires valid session cookie)
 */
export function registerAdminAuthRoutes(app: Hono, options: AdminAuthRoutesOptions): void {
  const basePath = (options.basePath ?? '/api/auth').replace(/\/+$/, '');
  const cookieName = options.cookieName ?? DEFAULT_SESSION_COOKIE_NAME;
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
  const cookieSecure = options.cookieSecure ?? false;
  const secret = options.sessionSecret ?? (() => options.provider.sessionSecret);

  const issueCookie = (c: Context): void => {
    const { token } = issueSessionToken(secret(), {
      ttlSeconds,
      nowMs: options.now?.() ?? Date.now(),
    });
    setCookie(c, cookieName, token, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: ttlSeconds,
      secure: cookieSecure,
    });
  };

  app.get(`${basePath}/status`, (c) => {
    const cookieValue = getCookie(c, cookieName);
    const verified = cookieValue
      ? verifySessionToken(cookieValue, secret(), options.now?.() ?? Date.now())
      : null;

    return c.json({
      ok: true,
      authenticated:
        verified?.ok === true && options.acceptsSubject?.(verified.session.sub) !== false,
      needsPasswordSetup: options.provider.needsPasswordSetup,
      mode: options.provider.mode,
    });
  });

  app.post(`${basePath}/setup`, async (c) => {
    if (!options.provider.needsPasswordSetup || !options.provider.setupAdminPassword) {
      return c.json({ ok: false, error: 'Admin password is already configured' }, 409);
    }
    const body = await readJsonBody(c);
    if (!body.ok) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = setupPasswordBodySchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: `Password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters`,
        },
        400,
      );
    }
    try {
      await options.provider.setupAdminPassword(parsed.data.password);
    } catch (err) {
      if (err instanceof AdminSetupConflictError) {
        return c.json({ ok: false, error: err.message }, 409);
      }
      const message = err instanceof Error ? err.message : 'Failed to configure admin password';
      return c.json({ ok: false, error: message }, 400);
    }
    issueCookie(c);
    return c.json({ ok: true });
  });

  app.post(`${basePath}/login`, async (c) => {
    if (options.provider.needsPasswordSetup) {
      return c.json({ ok: false, error: 'Initial admin password setup required' }, 409);
    }
    const body = await readJsonBody(c);
    if (!body.ok) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = passwordBodySchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Password is required' }, 400);
    }
    const valid = await options.provider.verifyAdminPassword(parsed.data.password);
    if (!valid) {
      return c.json({ ok: false, error: 'Invalid credentials' }, 401);
    }
    issueCookie(c);
    return c.json({ ok: true });
  });

  app.post(`${basePath}/logout`, (c) => {
    deleteCookie(c, cookieName, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      secure: cookieSecure,
    });
    return c.json({ ok: true });
  });

  const requireSession = createSessionAuthMiddleware({
    secret,
    acceptsSubject: options.acceptsSubject,
    cookieName,
    now: options.now,
  });

  app.post(`${basePath}/change-password`, requireSession, async (c) => {
    if (!options.provider.changeAdminPassword) {
      return c.json(
        { ok: false, error: 'Password changes are managed via environment variables in this mode' },
        400,
      );
    }
    const body = await readJsonBody(c);
    if (!body.ok) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = changePasswordBodySchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: `New password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters`,
        },
        400,
      );
    }
    try {
      await options.provider.changeAdminPassword(
        parsed.data.currentPassword,
        parsed.data.newPassword,
      );
    } catch (err) {
      if (err instanceof InvalidCredentialsError) {
        return c.json({ ok: false, error: err.message }, 401);
      }
      if (err instanceof AdminSetupConflictError) {
        return c.json({ ok: false, error: err.message }, 409);
      }
      const message = err instanceof Error ? err.message : 'Failed to change password';
      return c.json({ ok: false, error: message }, 400);
    }
    issueCookie(c);
    return c.json({ ok: true });
  });
}
