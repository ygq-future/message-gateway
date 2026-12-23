import {
  applyFailureToBucket,
  AUTH_MAX_FAILURES_BEFORE_LOCK,
  decryptSecret,
  encryptSecret,
  updateGlobalFailures,
  verifyRecoveryCode,
  verifyTotpCode,
  type AdminAuthStore,
  type AdminTwoFactorPendingSetup,
  type AdminTwoFactorStatus,
  type AdminTwoFactorStore,
  type AdminTwoFactorVerifyResult,
  type AuthAttemptState,
} from '@mg/shared';
import { z } from 'zod';
import type { WebhookHubDbHandle } from './db';
import { readSetting, writeSetting } from './settings';

export const AUTH_SESSION_EPOCH_SETTING_KEY = 'auth.sessionEpoch';
export const AUTH_ATTEMPTS_SETTING_KEY = 'auth.attempts';
export const AUTH_MFA_SETTING_KEY = 'auth.mfa';

export const MFA_SECRET_AAD = 'webhook-hub:admin-mfa:secret:v1';
const MFA_PENDING_AAD = 'webhook-hub:admin-mfa:pending:v1';
const MAX_PERSISTED_ATTEMPT_BUCKETS = 1000;
const ATTEMPT_RETENTION_MS = 60 * 60 * 1000;

const attemptStateSchema = z.object({
  windowStartMs: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
  lockLevel: z.number().int().nonnegative(),
  lockedUntilMs: z.number().int().nonnegative(),
  lastSeenMs: z.number().int().nonnegative(),
});

const persistedAttemptsSchema = z.object({
  buckets: z.record(z.string(), attemptStateSchema),
  globalFailures: z.array(z.number().int().nonnegative()),
});
type PersistedAttempts = z.infer<typeof persistedAttemptsSchema>;

const persistedMfaSchema = z.object({
  enabled: z.boolean(),
  enabledAt: z.string().nullable(),
  secretEnc: z.string().nullable(),
  lastUsedStep: z.number().int().nonnegative().nullable(),
  recoveryCodeHashes: z.array(z.string().min(1)),
  pendingSecretEnc: z.string().nullable(),
  pendingExpiresAtMs: z.number().int().nonnegative().nullable(),
});
type PersistedMfa = z.infer<typeof persistedMfaSchema>;

const EMPTY_ATTEMPTS: PersistedAttempts = { buckets: {}, globalFailures: [] };
const EMPTY_MFA: PersistedMfa = {
  enabled: false,
  enabledAt: null,
  secretEnc: null,
  lastUsedStep: null,
  recoveryCodeHashes: [],
  pendingSecretEnc: null,
  pendingExpiresAtMs: null,
};

function readAttempts(handle: WebhookHubDbHandle): PersistedAttempts {
  const raw = readSetting(handle, AUTH_ATTEMPTS_SETTING_KEY);
  const parsed = persistedAttemptsSchema.safeParse(raw);
  return parsed.success ? parsed.data : { buckets: {}, globalFailures: [] };
}

function pruneBuckets(
  buckets: Record<string, AuthAttemptState>,
  nowMs: number,
): Record<string, AuthAttemptState> {
  const cutoff = nowMs - ATTEMPT_RETENTION_MS;
  const entries = Object.entries(buckets).filter(
    ([, state]) => state.lockedUntilMs > nowMs || state.lastSeenMs >= cutoff,
  );
  if (entries.length > MAX_PERSISTED_ATTEMPT_BUCKETS) {
    entries.sort(([, a], [, b]) => b.lastSeenMs - a.lastSeenMs);
    entries.length = MAX_PERSISTED_ATTEMPT_BUCKETS;
  }
  return Object.fromEntries(entries);
}

function readMfa(handle: WebhookHubDbHandle): PersistedMfa {
  const raw = readSetting(handle, AUTH_MFA_SETTING_KEY);
  const parsed = persistedMfaSchema.safeParse(raw);
  return parsed.success ? parsed.data : { ...EMPTY_MFA };
}

export function clearPersistedAuthLockouts(handle: WebhookHubDbHandle, nowMs = Date.now()): void {
  writeSetting(handle, AUTH_ATTEMPTS_SETTING_KEY, EMPTY_ATTEMPTS, nowMs);
}

export function resetPersistedAdminMfa(handle: WebhookHubDbHandle, nowMs = Date.now()): number {
  writeSetting(handle, AUTH_MFA_SETTING_KEY, EMPTY_MFA, nowMs);
  const current = readSetting(handle, AUTH_SESSION_EPOCH_SETTING_KEY);
  const nextEpoch =
    typeof current === 'number' && Number.isInteger(current) && current >= 0 ? current + 1 : 1;
  writeSetting(handle, AUTH_SESSION_EPOCH_SETTING_KEY, nextEpoch, nowMs);
  return nextEpoch;
}

export interface HubAuthSecurity {
  readonly authStore: AdminAuthStore;
  readonly twoFactorStore: AdminTwoFactorStore;
  clearLockouts(): void;
  resetMfa(): number;
}

/**
 * SQLite-backed persistence for admin session revocation (`sessionEpoch`), per-IP exponential
 * backoff lockouts (no global hard lock), and AES-256-GCM encrypted TOTP + scrypt recovery codes.
 */
export function createHubAuthSecurity(
  handle: WebhookHubDbHandle,
  encryptKey: string,
  options?: { now?: () => number },
): HubAuthSecurity {
  const now = options?.now ?? (() => Date.now());

  const getSessionEpoch = (): number => {
    const raw = readSetting(handle, AUTH_SESSION_EPOCH_SETTING_KEY);
    return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : 0;
  };

  const bumpSessionEpoch = (): number => {
    const next = getSessionEpoch() + 1;
    writeSetting(handle, AUTH_SESSION_EPOCH_SETTING_KEY, next, now());
    return next;
  };

  const authStore: AdminAuthStore = {
    getSessionEpoch,
    bumpSessionEpoch,
    checkRateLimit(ip, nowMs, opts) {
      const state = readAttempts(handle);
      const key = opts?.trustedDevice ? `trusted:${ip}` : `ip:${ip}`;
      const bucket = state.buckets[key];
      if (bucket && bucket.lockedUntilMs > nowMs) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((bucket.lockedUntilMs - nowMs) / 1000)),
          reason: 'ip_locked',
        };
      }
      return { allowed: true };
    },
    recordFailure(ip, nowMs, opts) {
      const state = readAttempts(handle);
      const buckets = pruneBuckets(state.buckets, nowMs);
      const key = opts?.trustedDevice ? `trusted:${ip}` : `ip:${ip}`;
      const { next, lockedSeconds } = applyFailureToBucket(buckets[key], nowMs);
      buckets[key] = next;
      const global = updateGlobalFailures(state.globalFailures, nowMs);
      writeSetting(
        handle,
        AUTH_ATTEMPTS_SETTING_KEY,
        { buckets, globalFailures: global.next },
        nowMs,
      );
      return {
        failedCount: lockedSeconds !== undefined ? AUTH_MAX_FAILURES_BEFORE_LOCK : next.failures,
        ...(lockedSeconds !== undefined ? { lockedSeconds } : {}),
        globalRecentFailures: global.count,
      };
    },
    recordSuccess(ip) {
      const state = readAttempts(handle);
      const ipKey = `ip:${ip}`;
      const trustedKey = `trusted:${ip}`;
      if (!(ipKey in state.buckets) && !(trustedKey in state.buckets)) return;
      delete state.buckets[ipKey];
      delete state.buckets[trustedKey];
      writeSetting(handle, AUTH_ATTEMPTS_SETTING_KEY, state, now());
    },
    clearLockouts() {
      clearPersistedAuthLockouts(handle, now());
    },
  };

  const twoFactorStore: AdminTwoFactorStore = {
    isEnabled() {
      const mfa = readMfa(handle);
      return mfa.enabled && mfa.secretEnc !== null;
    },
    getStatus(): AdminTwoFactorStatus {
      const mfa = readMfa(handle);
      const enabled = mfa.enabled && mfa.secretEnc !== null;
      return {
        enabled,
        enabledAt: enabled ? mfa.enabledAt : null,
        remainingRecoveryCodes: enabled ? mfa.recoveryCodeHashes.length : 0,
      };
    },
    savePendingSetup(secret, expiresAtMs, nowMs) {
      const mfa = readMfa(handle);
      writeSetting(
        handle,
        AUTH_MFA_SETTING_KEY,
        {
          ...mfa,
          pendingSecretEnc: encryptSecret(secret, encryptKey, MFA_PENDING_AAD),
          pendingExpiresAtMs: expiresAtMs,
        },
        nowMs,
      );
    },
    getPendingSetup(nowMs): AdminTwoFactorPendingSetup | null {
      const mfa = readMfa(handle);
      if (!mfa.pendingSecretEnc || !mfa.pendingExpiresAtMs || mfa.pendingExpiresAtMs <= nowMs) {
        return null;
      }
      try {
        return {
          secret: decryptSecret(mfa.pendingSecretEnc, encryptKey, MFA_PENDING_AAD),
          expiresAtMs: mfa.pendingExpiresAtMs,
        };
      } catch {
        return null;
      }
    },
    clearPendingSetup() {
      const mfa = readMfa(handle);
      writeSetting(
        handle,
        AUTH_MFA_SETTING_KEY,
        { ...mfa, pendingSecretEnc: null, pendingExpiresAtMs: null },
        now(),
      );
    },
    activate(secret, recoveryCodeHashes, lastUsedStep, nowMs) {
      writeSetting(
        handle,
        AUTH_MFA_SETTING_KEY,
        {
          enabled: true,
          enabledAt: new Date(nowMs).toISOString(),
          secretEnc: encryptSecret(secret, encryptKey, MFA_SECRET_AAD),
          lastUsedStep,
          recoveryCodeHashes,
          pendingSecretEnc: null,
          pendingExpiresAtMs: null,
        },
        nowMs,
      );
    },
    async verifyCode(code, nowMs): Promise<AdminTwoFactorVerifyResult> {
      const mfa = readMfa(handle);
      if (!mfa.enabled || !mfa.secretEnc) {
        return { ok: false, reason: 'disabled' };
      }
      let secret: string;
      try {
        secret = decryptSecret(mfa.secretEnc, encryptKey, MFA_SECRET_AAD);
      } catch {
        return { ok: false, reason: 'invalid_code' };
      }

      const totpResult = verifyTotpCode(secret, code, {
        nowMs,
        lastUsedStep: mfa.lastUsedStep,
      });
      if (totpResult.ok) {
        writeSetting(
          handle,
          AUTH_MFA_SETTING_KEY,
          { ...mfa, lastUsedStep: totpResult.step },
          nowMs,
        );
        return { ok: true, usedRecoveryCode: false };
      }
      if (totpResult.reason === 'replayed') {
        return { ok: false, reason: 'replayed' };
      }

      // Fall back to one-time recovery codes (scrypt-hashed).
      for (let i = 0; i < mfa.recoveryCodeHashes.length; i += 1) {
        const hash = mfa.recoveryCodeHashes[i];
        if (!hash) continue;
        if (await verifyRecoveryCode(code, hash)) {
          const nextHashes = mfa.recoveryCodeHashes.filter((_, idx) => idx !== i);
          writeSetting(
            handle,
            AUTH_MFA_SETTING_KEY,
            { ...mfa, recoveryCodeHashes: nextHashes },
            nowMs,
          );
          return {
            ok: true,
            usedRecoveryCode: true,
            remainingRecoveryCodes: nextHashes.length,
          };
        }
      }
      return {
        ok: false,
        reason: totpResult.reason === 'invalid_format' ? 'invalid_format' : 'invalid_code',
      };
    },
    replaceRecoveryCodes(recoveryCodeHashes, nowMs) {
      const mfa = readMfa(handle);
      writeSetting(handle, AUTH_MFA_SETTING_KEY, { ...mfa, recoveryCodeHashes }, nowMs);
    },
    disable(nowMs) {
      writeSetting(handle, AUTH_MFA_SETTING_KEY, EMPTY_MFA, nowMs);
    },
  };

  return {
    authStore,
    twoFactorStore,
    clearLockouts: () => clearPersistedAuthLockouts(handle, now()),
    resetMfa: () => resetPersistedAdminMfa(handle, now()),
  };
}
