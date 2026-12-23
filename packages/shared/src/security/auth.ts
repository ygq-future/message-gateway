import {
  DEFAULT_MFA_PENDING_TTL_SECONDS,
  DEFAULT_SESSION_COOKIE_NAME,
  DEFAULT_SESSION_TTL_SECONDS,
  DEFAULT_TRUSTED_DEVICE_TTL_SECONDS,
  MAX_ADMIN_PASSWORD_LENGTH,
  MIN_ADMIN_PASSWORD_LENGTH,
} from '../defaults';
import { createHmac, randomBytes } from 'node:crypto';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { readJsonBody } from '../http';
import {
  AUTH_GLOBAL_ALERT_THRESHOLD,
  createInMemoryAuthStore,
  createPasswordConcurrencyGuard,
  type AdminAuthStore,
  type AuthBruteForceAlert,
} from './auth-throttle';
import { resolveClientIp } from './client-ip';
import { constantTimeEqual } from './crypto';
import {
  registerAdminTwoFactorRoutes,
  type AdminTwoFactorPendingSetup,
  type AdminTwoFactorStatus,
  type AdminTwoFactorStore,
  type AdminTwoFactorVerifyResult,
} from './auth-two-factor';

export type {
  AdminTwoFactorPendingSetup,
  AdminTwoFactorStatus,
  AdminTwoFactorStore,
  AdminTwoFactorVerifyResult,
};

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
  epoch: z.number().int().nonnegative().optional(),
});
export type AdminSession = z.infer<typeof sessionPayloadSchema>;

const scopedTokenPayloadSchema = z.object({
  sub: z.string().min(1),
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
  epoch: z.number().int().nonnegative(),
  nonce: z.string().min(1).optional(),
});

export type SessionVerifyResult =
  | { ok: true; session: AdminSession }
  | {
      ok: false;
      reason: 'missing_secret' | 'malformed' | 'invalid_signature' | 'expired' | 'revoked';
    };

const requestSessionStore = new WeakMap<Request, AdminSession>();

function deriveSubSecret(secret: string, domain: string): string {
  return createHmac('sha256', secret).update(domain).digest('base64url');
}

function signTokenPayload(payload: object, secret: string): string {
  if (secret.trim().length === 0) {
    throw new Error('Session signing secret must not be empty');
  }
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

function verifyTokenEnvelope(
  token: string,
  secret: string,
):
  | { ok: true; data: unknown }
  | { ok: false; reason: 'missing_secret' | 'malformed' | 'invalid_signature' } {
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
  try {
    return {
      ok: true,
      data: JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')),
    };
  } catch {
    return { ok: false, reason: 'malformed' };
  }
}

/**
 * Signs an admin session payload using HMAC-SHA256 (`<payload_b64url>.<signature_b64url>`).
 */
export function signSessionToken(session: AdminSession, secret: string): string {
  const validated = sessionPayloadSchema.parse(session);
  return signTokenPayload(validated, secret);
}

/**
 * Creates a fresh signed session token valid for `ttlSeconds` starting at `nowMs`.
 */
export function issueSessionToken(
  secret: string,
  options?: { subject?: string; ttlSeconds?: number; nowMs?: number; epoch?: number },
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
    ...(options?.epoch !== undefined ? { epoch: options.epoch } : {}),
  };
  return { token: signSessionToken(session, secret), session };
}

/**
 * Verifies a signed HMAC-SHA256 session cookie token in constant time and enforces expiration
 * plus optional session epoch revocation.
 */
export function verifySessionToken(
  token: string,
  secret: string,
  nowMs = Date.now(),
  expectedEpoch?: number,
): SessionVerifyResult {
  const env = verifyTokenEnvelope(token, secret);
  if (!env.ok) return env;

  const parsed = sessionPayloadSchema.safeParse(env.data);
  if (!parsed.success) {
    return { ok: false, reason: 'malformed' };
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (parsed.data.exp <= nowSec || parsed.data.iat > nowSec + MAX_IAT_FUTURE_SKEW_SECONDS) {
    return { ok: false, reason: 'expired' };
  }
  if (expectedEpoch !== undefined && (parsed.data.epoch ?? 0) !== expectedEpoch) {
    return { ok: false, reason: 'revoked' };
  }

  return { ok: true, session: parsed.data };
}

function issueScopedToken(
  secret: string,
  sub: string,
  ttlSeconds: number,
  epoch: number,
  nowMs: number,
  nonce?: string,
): string {
  const nowSec = Math.floor(nowMs / 1000);
  return signTokenPayload(
    { sub, iat: nowSec, exp: nowSec + ttlSeconds, epoch, ...(nonce ? { nonce } : {}) },
    secret,
  );
}

function verifyScopedToken(
  token: string | undefined,
  secret: string,
  expectedSub: string,
  expectedEpoch: number,
  nowMs: number,
): { ok: true; nonce?: string } | { ok: false } {
  if (!token) return { ok: false };
  const env = verifyTokenEnvelope(token, secret);
  if (!env.ok) return { ok: false };
  const parsed = scopedTokenPayloadSchema.safeParse(env.data);
  if (!parsed.success) return { ok: false };
  const nowSec = Math.floor(nowMs / 1000);
  if (
    parsed.data.sub !== expectedSub ||
    parsed.data.epoch !== expectedEpoch ||
    parsed.data.exp <= nowSec ||
    parsed.data.iat > nowSec + MAX_IAT_FUTURE_SKEW_SECONDS
  ) {
    return { ok: false };
  }
  return { ok: true, ...(parsed.data.nonce ? { nonce: parsed.data.nonce } : {}) };
}

/**
 * Returns the authenticated `AdminSession` attached by `createSessionAuthMiddleware`, if present.
 */
export function getAdminSession(c: Context): AdminSession | undefined {
  return requestSessionStore.get(c.req.raw);
}

export interface SessionAuthMiddlewareOptions {
  acceptsSubject?: (subject: string) => boolean;
  /** HMAC-SHA256 signing secret (`SESSION_SECRET`) or dynamic getter. */
  secret: string | (() => string);
  /** Cookie name. Defaults to `'mg_session'`. */
  cookieName?: string;
  /** Optional clock provider for deterministic tests. */
  now?: () => number;
  /** Optional epoch getter for server-side session revocation. */
  getSessionEpoch?: () => number;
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
    const expectedEpoch = options.getSessionEpoch?.();
    const result = verifySessionToken(
      cookieValue,
      secret,
      options.now?.() ?? Date.now(),
      expectedEpoch,
    );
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
  /** Cookie `Path` attribute scoping admin cookies to the console sub-path. Defaults to `'/'`. */
  cookiePath?: string;
  /** Optional clock provider for deterministic tests. */
  now?: () => number;
  /** Persistent session-epoch and per-IP brute-force protection store. */
  authStore?: AdminAuthStore;
  /** Optional encrypted TOTP + recovery-code persistence store. */
  twoFactorStore?: AdminTwoFactorStore;
  /** Trusted reverse-proxy IPs/CIDRs permitted to supply forwarded client IP headers. */
  trustedProxies?: readonly string[];
  /** Label shown in authenticator apps (`issuer`). Defaults to `'Message Gateway'`. */
  totpIssuer?: string;
  /** Optional callback triggered when an IP locks out or global failures spike. */
  onBruteForceAlert?: (alert: AuthBruteForceAlert) => void;
}

const passwordBodySchema = z.object({
  password: z.string().min(1).max(MAX_ADMIN_PASSWORD_LENGTH),
});

const setupPasswordBodySchema = z.object({
  password: z.string().min(MIN_ADMIN_PASSWORD_LENGTH).max(MAX_ADMIN_PASSWORD_LENGTH),
});

const changePasswordBodySchema = z.object({
  currentPassword: z.string().min(1).max(MAX_ADMIN_PASSWORD_LENGTH),
  newPassword: z.string().min(MIN_ADMIN_PASSWORD_LENGTH).max(MAX_ADMIN_PASSWORD_LENGTH),
});

/**
 * Registers standardized admin authentication endpoints on a Hono admin server:
 * - `GET  <basePath>/status`
 * - `POST <basePath>/setup`
 * - `POST <basePath>/login` (rate-limited per IP; returns `mfaRequired` when 2FA is active)
 * - `POST <basePath>/logout`
 * - `POST <basePath>/logout-all` (bumps session epoch)
 * - `POST <basePath>/change-password` (bumps session epoch)
 * - `GET  <basePath>/2fa/status`
 * - `POST <basePath>/2fa/setup`
 * - `POST <basePath>/2fa/confirm`
 * - `POST <basePath>/2fa/verify`
 * - `POST <basePath>/2fa/disable`
 * - `POST <basePath>/2fa/recovery-codes/regenerate`
 */
export function registerAdminAuthRoutes(app: Hono, options: AdminAuthRoutesOptions): void {
  const basePath = (options.basePath ?? '/api/auth').replace(/\/+$/, '');
  const cookieName = options.cookieName ?? DEFAULT_SESSION_COOKIE_NAME;
  const mfaCookieName = `${cookieName}_mfa`;
  const deviceCookieName = `${cookieName}_device`;
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
  const cookieSecure = options.cookieSecure ?? false;
  const cookiePath = options.cookiePath || '/';
  const secret = options.sessionSecret ?? (() => options.provider.sessionSecret);
  const now = options.now ?? (() => Date.now());
  const authStore = options.authStore ?? createInMemoryAuthStore();
  const twoFactor = options.twoFactorStore;
  const trustedProxies = options.trustedProxies ?? [];
  const runPasswordCheck = createPasswordConcurrencyGuard();

  const mfaSecret = () => deriveSubSecret(secret(), 'mg/auth/mfa-pending/v1');
  const deviceSecret = () => deriveSubSecret(secret(), 'mg/auth/trusted-device/v1');

  const clearCookieByName = (c: Context, name: string): void => {
    deleteCookie(c, name, {
      httpOnly: true,
      sameSite: 'Lax',
      path: cookiePath,
      secure: cookieSecure,
    });
  };

  const issueCookie = (c: Context): void => {
    const nowMs = now();
    const epoch = authStore.getSessionEpoch();
    const { token } = issueSessionToken(secret(), { ttlSeconds, nowMs, epoch });
    setCookie(c, cookieName, token, {
      httpOnly: true,
      sameSite: 'Lax',
      path: cookiePath,
      maxAge: ttlSeconds,
      secure: cookieSecure,
    });
    const deviceToken = issueScopedToken(
      deviceSecret(),
      'trusted_device',
      DEFAULT_TRUSTED_DEVICE_TTL_SECONDS,
      epoch,
      nowMs,
    );
    setCookie(c, deviceCookieName, deviceToken, {
      httpOnly: true,
      sameSite: 'Lax',
      path: cookiePath,
      maxAge: DEFAULT_TRUSTED_DEVICE_TTL_SECONDS,
      secure: cookieSecure,
    });
  };

  const issueMfaChallengeCookie = (c: Context): void => {
    const nonce = randomBytes(16).toString('base64url');
    const token = issueScopedToken(
      mfaSecret(),
      'mfa_pending',
      DEFAULT_MFA_PENDING_TTL_SECONDS,
      authStore.getSessionEpoch(),
      now(),
      nonce,
    );
    setCookie(c, mfaCookieName, token, {
      httpOnly: true,
      sameSite: 'Lax',
      path: cookiePath,
      maxAge: DEFAULT_MFA_PENDING_TTL_SECONDS,
      secure: cookieSecure,
    });
  };

  const isTrustedDevice = (c: Context, nowMs: number): boolean => {
    const token = getCookie(c, deviceCookieName);
    return verifyScopedToken(
      token,
      deviceSecret(),
      'trusted_device',
      authStore.getSessionEpoch(),
      nowMs,
    ).ok;
  };

  const verifyMfaChallenge = (
    c: Context,
    nowMs: number,
  ): { ok: true; nonce: string } | { ok: false } => {
    const token = getCookie(c, mfaCookieName);
    const verified = verifyScopedToken(
      token,
      mfaSecret(),
      'mfa_pending',
      authStore.getSessionEpoch(),
      nowMs,
    );
    if (!verified.ok || !verified.nonce) return { ok: false };
    return { ok: true, nonce: verified.nonce };
  };

  const handleFailedAttempt = (
    c: Context,
    ip: string,
    nowMs: number,
    trustedDevice: boolean,
  ): Response | null => {
    const outcome = authStore.recordFailure(ip, nowMs, { trustedDevice });
    if (
      outcome.lockedSeconds !== undefined ||
      outcome.globalRecentFailures === AUTH_GLOBAL_ALERT_THRESHOLD
    ) {
      options.onBruteForceAlert?.({
        ip,
        failedCount: outcome.failedCount,
        ...(outcome.lockedSeconds !== undefined ? { lockedSeconds: outcome.lockedSeconds } : {}),
        globalRecentFailures: outcome.globalRecentFailures,
      });
    }
    if (outcome.lockedSeconds !== undefined) {
      c.header('Retry-After', String(outcome.lockedSeconds));
      return c.json(
        {
          ok: false,
          error: 'Too many failed attempts. Please try again later.',
          code: 'rate_limited',
          retryAfterSeconds: outcome.lockedSeconds,
        },
        429,
      );
    }
    return null;
  };

  const rejectRateLimited = (c: Context, retryAfterSeconds: number, message: string): Response => {
    c.header('Retry-After', String(retryAfterSeconds));
    return c.json({ ok: false, error: message, code: 'rate_limited', retryAfterSeconds }, 429);
  };

  const checkThrottle = (
    c: Context,
    ip: string,
    nowMs: number,
    trustedDevice: boolean,
  ): Response | null => {
    const decision = authStore.checkRateLimit(ip, nowMs, { trustedDevice });
    if (!decision.allowed) {
      return rejectRateLimited(
        c,
        decision.retryAfterSeconds,
        'Too many failed attempts. Please try again later.',
      );
    }
    return null;
  };

  const verifyPasswordGuarded = async (
    c: Context,
    candidate: string,
  ): Promise<{ ok: true; valid: boolean } | { ok: false; response: Response }> => {
    const result = await runPasswordCheck(() => options.provider.verifyAdminPassword(candidate));
    if (!result.ok) {
      return {
        ok: false,
        response: rejectRateLimited(c, 2, 'Authentication busy. Please retry shortly.'),
      };
    }
    return { ok: true, valid: result.value };
  };

  app.get(`${basePath}/status`, (c) => {
    const nowMs = now();
    const epoch = authStore.getSessionEpoch();
    const cookieValue = getCookie(c, cookieName);
    const verified = cookieValue ? verifySessionToken(cookieValue, secret(), nowMs, epoch) : null;
    const authenticated =
      verified?.ok === true && options.acceptsSubject?.(verified.session.sub) !== false;
    const twoFactorEnabled = twoFactor?.isEnabled() ?? false;
    const mfaRequired = !authenticated && twoFactorEnabled && verifyMfaChallenge(c, nowMs).ok;

    return c.json({
      ok: true,
      authenticated,
      needsPasswordSetup: options.provider.needsPasswordSetup,
      mode: options.provider.mode,
      mfaRequired,
      ...(authenticated ? { mfaEnabled: twoFactorEnabled } : {}),
    });
  });

  app.post(`${basePath}/setup`, async (c) => {
    if (!options.provider.needsPasswordSetup || !options.provider.setupAdminPassword) {
      return c.json({ ok: false, error: 'Admin password is already configured' }, 409);
    }
    const raw = await readJsonBody(c);
    if (raw === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = setupPasswordBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: `Password must be between ${MIN_ADMIN_PASSWORD_LENGTH} and ${MAX_ADMIN_PASSWORD_LENGTH} characters`,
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
    const nowMs = now();
    const ip = resolveClientIp(c.req.raw, trustedProxies);
    const trustedDevice = isTrustedDevice(c, nowMs);
    const throttled = checkThrottle(c, ip, nowMs, trustedDevice);
    if (throttled) return throttled;

    const raw = await readJsonBody(c);
    if (raw === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = passwordBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Password is required' }, 400);
    }
    const checked = await verifyPasswordGuarded(c, parsed.data.password);
    if (!checked.ok) return checked.response;
    if (!checked.valid) {
      const locked = handleFailedAttempt(c, ip, nowMs, trustedDevice);
      if (locked) return locked;
      return c.json({ ok: false, error: 'Invalid credentials' }, 401);
    }

    if (twoFactor?.isEnabled()) {
      issueMfaChallengeCookie(c);
      return c.json({ ok: true, mfaRequired: true });
    }

    authStore.recordSuccess(ip);
    clearCookieByName(c, mfaCookieName);
    issueCookie(c);
    return c.json({ ok: true });
  });

  app.post(`${basePath}/logout`, (c) => {
    clearCookieByName(c, cookieName);
    clearCookieByName(c, mfaCookieName);
    return c.json({ ok: true });
  });

  const requireSession = createSessionAuthMiddleware({
    secret,
    acceptsSubject: options.acceptsSubject,
    cookieName,
    now,
    getSessionEpoch: () => authStore.getSessionEpoch(),
  });

  app.post(`${basePath}/logout-all`, requireSession, (c) => {
    authStore.bumpSessionEpoch();
    clearCookieByName(c, cookieName);
    clearCookieByName(c, mfaCookieName);
    clearCookieByName(c, deviceCookieName);
    return c.json({ ok: true });
  });

  app.post(`${basePath}/change-password`, requireSession, async (c) => {
    if (!options.provider.changeAdminPassword) {
      return c.json(
        { ok: false, error: 'Password changes are managed via environment variables in this mode' },
        400,
      );
    }
    const nowMs = now();
    const ip = resolveClientIp(c.req.raw, trustedProxies);
    const trustedDevice = isTrustedDevice(c, nowMs);
    const throttled = checkThrottle(c, ip, nowMs, trustedDevice);
    if (throttled) return throttled;

    const raw = await readJsonBody(c);
    if (raw === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = changePasswordBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: `New password must be between ${MIN_ADMIN_PASSWORD_LENGTH} and ${MAX_ADMIN_PASSWORD_LENGTH} characters`,
        },
        400,
      );
    }
    try {
      const checked = await runPasswordCheck(() =>
        options.provider.changeAdminPassword!(parsed.data.currentPassword, parsed.data.newPassword),
      );
      if (!checked.ok) {
        return rejectRateLimited(c, 2, 'Authentication busy. Please retry shortly.');
      }
    } catch (err) {
      if (err instanceof InvalidCredentialsError) {
        const locked = handleFailedAttempt(c, ip, nowMs, trustedDevice);
        if (locked) return locked;
        return c.json({ ok: false, error: err.message }, 401);
      }
      if (err instanceof AdminSetupConflictError) {
        return c.json({ ok: false, error: err.message }, 409);
      }
      const message = err instanceof Error ? err.message : 'Failed to change password';
      return c.json({ ok: false, error: message }, 400);
    }
    authStore.recordSuccess(ip);
    authStore.bumpSessionEpoch();
    issueCookie(c);
    return c.json({ ok: true });
  });

  registerAdminTwoFactorRoutes(app, {
    basePath,
    requireSession,
    twoFactor,
    totpIssuer: options.totpIssuer ?? 'Message Gateway',
    now,
    mfaCookieName,
    clearCookieByName,
    issueCookie,
    bumpSessionEpoch: () => authStore.bumpSessionEpoch(),
    resolveRequestContext: (c, nowMs) => ({
      ip: resolveClientIp(c.req.raw, trustedProxies),
      trustedDevice: isTrustedDevice(c, nowMs),
    }),
    checkThrottle,
    handleFailedAttempt,
    recordSuccess: (ip) => authStore.recordSuccess(ip),
    verifyMfaChallenge,
    verifyPasswordGuarded,
    runGuarded: runPasswordCheck,
    rejectBusy: (c) => rejectRateLimited(c, 2, 'Authentication busy. Please retry shortly.'),
  });
}
