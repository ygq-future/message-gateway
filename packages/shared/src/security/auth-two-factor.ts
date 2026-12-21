import type { Context, Hono, MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { MAX_ADMIN_PASSWORD_LENGTH } from '../defaults';
import { readJsonBody } from '../http';
import {
  buildOtpAuthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  verifyTotpCode,
} from './totp';

const MAX_MFA_CHALLENGE_FAILURES = 5;
const MFA_SETUP_TTL_MS = 10 * 60 * 1000;

export interface AdminTwoFactorStatus {
  enabled: boolean;
  enabledAt: string | null;
  remainingRecoveryCodes: number;
}

export interface AdminTwoFactorPendingSetup {
  secret: string;
  expiresAtMs: number;
}

export type AdminTwoFactorVerifyResult =
  | { ok: true; usedRecoveryCode: boolean; remainingRecoveryCodes?: number }
  | { ok: false; reason: 'disabled' | 'invalid_format' | 'invalid_code' | 'replayed' };

/** Persistence seam for TOTP secret (encrypted by the host) and recovery code hashes. */
export interface AdminTwoFactorStore {
  isEnabled(): boolean;
  getStatus(): AdminTwoFactorStatus;
  savePendingSetup(secret: string, expiresAtMs: number, nowMs: number): void;
  getPendingSetup(nowMs: number): AdminTwoFactorPendingSetup | null;
  clearPendingSetup(): void;
  activate(secret: string, recoveryCodeHashes: string[], lastUsedStep: number, nowMs: number): void;
  verifyCode(code: string, nowMs: number): Promise<AdminTwoFactorVerifyResult>;
  replaceRecoveryCodes(recoveryCodeHashes: string[], nowMs: number): void;
  disable(nowMs: number): void;
}

export interface TwoFactorRouteHelpers {
  basePath: string;
  requireSession: MiddlewareHandler;
  twoFactor?: AdminTwoFactorStore;
  totpIssuer: string;
  now: () => number;
  mfaCookieName: string;
  clearCookieByName: (c: Context, name: string) => void;
  issueCookie: (c: Context) => void;
  bumpSessionEpoch: () => number;
  resolveRequestContext: (c: Context, nowMs: number) => { ip: string; trustedDevice: boolean };
  checkThrottle: (c: Context, ip: string, nowMs: number, trustedDevice: boolean) => Response | null;
  handleFailedAttempt: (
    c: Context,
    ip: string,
    nowMs: number,
    trustedDevice: boolean,
  ) => Response | null;
  recordSuccess: (ip: string) => void;
  verifyMfaChallenge: (c: Context, nowMs: number) => { ok: true; nonce: string } | { ok: false };
  verifyPasswordGuarded: (
    c: Context,
    candidate: string,
  ) => Promise<{ ok: true; valid: boolean } | { ok: false; response: Response }>;
  runGuarded: <T>(fn: () => Promise<T>) => Promise<{ ok: true; value: T } | { ok: false }>;
  rejectBusy: (c: Context) => Response;
}

const mfaCodeBodySchema = z.object({
  code: z.string().trim().min(1).max(32),
});

const currentPasswordBodySchema = z.object({
  currentPassword: z.string().min(1).max(MAX_ADMIN_PASSWORD_LENGTH),
});

const passwordAndCodeBodySchema = z.object({
  currentPassword: z.string().min(1).max(MAX_ADMIN_PASSWORD_LENGTH),
  code: z.string().trim().min(1).max(32),
});

async function requirePasswordAndCode(
  c: Context,
  h: TwoFactorRouteHelpers,
  twoFactor: AdminTwoFactorStore,
): Promise<{ ok: true; ip: string; nowMs: number } | { ok: false; response: Response }> {
  const nowMs = h.now();
  const { ip, trustedDevice } = h.resolveRequestContext(c, nowMs);
  const throttled = h.checkThrottle(c, ip, nowMs, trustedDevice);
  if (throttled) return { ok: false, response: throttled };

  const raw = await readJsonBody(c);
  if (raw === undefined) {
    return { ok: false, response: c.json({ ok: false, error: 'Invalid JSON request body' }, 400) };
  }
  const parsed = passwordAndCodeBodySchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: c.json(
        { ok: false, error: 'Current password and verification code are required' },
        400,
      ),
    };
  }
  const checked = await h.verifyPasswordGuarded(c, parsed.data.currentPassword);
  if (!checked.ok) return checked;
  if (!checked.valid) {
    const locked = h.handleFailedAttempt(c, ip, nowMs, trustedDevice);
    return {
      ok: false,
      response: locked ?? c.json({ ok: false, error: 'Invalid credentials' }, 401),
    };
  }
  const codeCheck = await h.runGuarded(() => twoFactor.verifyCode(parsed.data.code, nowMs));
  if (!codeCheck.ok) {
    return { ok: false, response: h.rejectBusy(c) };
  }
  if (!codeCheck.value.ok) {
    const locked = h.handleFailedAttempt(c, ip, nowMs, trustedDevice);
    return {
      ok: false,
      response: locked ?? c.json({ ok: false, error: 'Invalid verification code' }, 401),
    };
  }
  return { ok: true, ip, nowMs };
}

/** Registers TOTP 2FA verification, enrollment, recovery-code rotation, and disable endpoints. */
export function registerAdminTwoFactorRoutes(app: Hono, h: TwoFactorRouteHelpers): void {
  const { basePath, requireSession, twoFactor } = h;
  const mfaChallengeFailures = new Map<string, number>();

  app.post(`${basePath}/2fa/verify`, async (c) => {
    if (!twoFactor || !twoFactor.isEnabled()) {
      h.clearCookieByName(c, h.mfaCookieName);
      return c.json({ ok: false, error: 'Two-factor authentication is not enabled' }, 400);
    }
    const nowMs = h.now();
    const { ip, trustedDevice } = h.resolveRequestContext(c, nowMs);
    const throttled = h.checkThrottle(c, ip, nowMs, trustedDevice);
    if (throttled) return throttled;

    const challenge = h.verifyMfaChallenge(c, nowMs);
    if (!challenge.ok) {
      h.clearCookieByName(c, h.mfaCookieName);
      return c.json({ ok: false, error: 'Verification challenge expired. Sign in again.' }, 401);
    }

    const raw = await readJsonBody(c);
    if (raw === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = mfaCodeBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Verification code is required' }, 400);
    }

    const guardResult = await h.runGuarded(() => twoFactor.verifyCode(parsed.data.code, nowMs));
    if (!guardResult.ok) return h.rejectBusy(c);

    const result = guardResult.value;
    if (!result.ok) {
      const challengeFails = (mfaChallengeFailures.get(challenge.nonce) ?? 0) + 1;
      if (challengeFails >= MAX_MFA_CHALLENGE_FAILURES) {
        mfaChallengeFailures.delete(challenge.nonce);
        h.clearCookieByName(c, h.mfaCookieName);
      } else {
        mfaChallengeFailures.set(challenge.nonce, challengeFails);
        if (mfaChallengeFailures.size > 256) {
          const oldest = mfaChallengeFailures.keys().next().value;
          if (oldest !== undefined) mfaChallengeFailures.delete(oldest);
        }
      }
      const locked = h.handleFailedAttempt(c, ip, nowMs, trustedDevice);
      if (locked) return locked;
      const error =
        result.reason === 'replayed'
          ? 'This verification code was already used. Wait for the next code.'
          : 'Invalid verification code';
      return c.json({ ok: false, error }, 401);
    }

    mfaChallengeFailures.delete(challenge.nonce);
    h.recordSuccess(ip);
    h.clearCookieByName(c, h.mfaCookieName);
    h.issueCookie(c);
    return c.json({
      ok: true,
      ...(result.usedRecoveryCode
        ? {
            usedRecoveryCode: true,
            ...(result.remainingRecoveryCodes !== undefined
              ? { remainingRecoveryCodes: result.remainingRecoveryCodes }
              : {}),
          }
        : {}),
    });
  });

  app.get(`${basePath}/2fa/status`, requireSession, (c) => {
    if (!twoFactor) {
      return c.json({ ok: true, enabled: false, enabledAt: null, remainingRecoveryCodes: 0 });
    }
    return c.json({ ok: true, ...twoFactor.getStatus() });
  });

  app.post(`${basePath}/2fa/setup`, requireSession, async (c) => {
    if (!twoFactor) {
      return c.json({ ok: false, error: 'Two-factor authentication is not available' }, 400);
    }
    const nowMs = h.now();
    const { ip, trustedDevice } = h.resolveRequestContext(c, nowMs);
    const throttled = h.checkThrottle(c, ip, nowMs, trustedDevice);
    if (throttled) return throttled;

    const raw = await readJsonBody(c);
    if (raw === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = currentPasswordBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Current password is required' }, 400);
    }
    const checked = await h.verifyPasswordGuarded(c, parsed.data.currentPassword);
    if (!checked.ok) return checked.response;
    if (!checked.valid) {
      const locked = h.handleFailedAttempt(c, ip, nowMs, trustedDevice);
      if (locked) return locked;
      return c.json({ ok: false, error: 'Invalid credentials' }, 401);
    }
    h.recordSuccess(ip);
    const totpSecret = generateTotpSecret();
    const expiresAtMs = nowMs + MFA_SETUP_TTL_MS;
    twoFactor.savePendingSetup(totpSecret, expiresAtMs, nowMs);
    return c.json({
      ok: true,
      secret: totpSecret,
      otpauthUri: buildOtpAuthUri({
        secret: totpSecret,
        issuer: h.totpIssuer,
        accountName: 'admin',
      }),
      expiresAt: new Date(expiresAtMs).toISOString(),
    });
  });

  app.post(`${basePath}/2fa/confirm`, requireSession, async (c) => {
    if (!twoFactor) {
      return c.json({ ok: false, error: 'Two-factor authentication is not available' }, 400);
    }
    const nowMs = h.now();
    const pending = twoFactor.getPendingSetup(nowMs);
    if (!pending) {
      return c.json({ ok: false, error: 'No active 2FA setup session. Start again.' }, 400);
    }
    const raw = await readJsonBody(c);
    if (raw === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = mfaCodeBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Verification code is required' }, 400);
    }
    const verified = verifyTotpCode(pending.secret, parsed.data.code, { nowMs });
    if (!verified.ok) {
      return c.json({ ok: false, error: 'Invalid verification code' }, 401);
    }
    const recoveryCodes = generateRecoveryCodes();
    const hashes = await Promise.all(recoveryCodes.map((code) => hashRecoveryCode(code)));
    twoFactor.activate(pending.secret, hashes, verified.step, nowMs);
    h.bumpSessionEpoch();
    h.issueCookie(c);
    return c.json({
      ok: true,
      enabled: true,
      recoveryCodes,
      remainingRecoveryCodes: recoveryCodes.length,
    });
  });

  app.post(`${basePath}/2fa/disable`, requireSession, async (c) => {
    if (!twoFactor || !twoFactor.isEnabled()) {
      return c.json({ ok: false, error: 'Two-factor authentication is not enabled' }, 400);
    }
    const auth = await requirePasswordAndCode(c, h, twoFactor);
    if (!auth.ok) return auth.response;
    h.recordSuccess(auth.ip);
    twoFactor.disable(auth.nowMs);
    h.bumpSessionEpoch();
    h.issueCookie(c);
    return c.json({ ok: true, enabled: false });
  });

  app.post(`${basePath}/2fa/recovery-codes/regenerate`, requireSession, async (c) => {
    if (!twoFactor || !twoFactor.isEnabled()) {
      return c.json({ ok: false, error: 'Two-factor authentication is not enabled' }, 400);
    }
    const auth = await requirePasswordAndCode(c, h, twoFactor);
    if (!auth.ok) return auth.response;
    h.recordSuccess(auth.ip);
    const recoveryCodes = generateRecoveryCodes();
    const hashes = await Promise.all(recoveryCodes.map((code) => hashRecoveryCode(code)));
    twoFactor.replaceRecoveryCodes(hashes, auth.nowMs);
    return c.json({
      ok: true,
      recoveryCodes,
      remainingRecoveryCodes: recoveryCodes.length,
    });
  });
}
