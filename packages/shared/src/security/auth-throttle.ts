export const AUTH_FAILURE_WINDOW_MS = 5 * 60 * 1000;
export const AUTH_MAX_FAILURES_BEFORE_LOCK = 5;
export const AUTH_GLOBAL_ALERT_WINDOW_MS = 10 * 60 * 1000;
export const AUTH_GLOBAL_ALERT_THRESHOLD = 20;
export const AUTH_LOCKOUT_BACKOFF_SECONDS = [30, 120, 600, 1800, 3600] as const;
export const MAX_CONCURRENT_PASSWORD_CHECKS = 2;

export interface AuthAttemptState {
  windowStartMs: number;
  failures: number;
  lockLevel: number;
  lockedUntilMs: number;
  lastSeenMs: number;
}

export type AuthThrottleDecision =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number; reason: 'ip_locked' | 'concurrency' };

export interface AuthFailureOutcome {
  failedCount: number;
  lockedSeconds?: number;
  globalRecentFailures: number;
}

export interface AuthBruteForceAlert {
  ip: string;
  failedCount: number;
  lockedSeconds?: number;
  globalRecentFailures: number;
}

export interface AdminAuthStore {
  getSessionEpoch(): number;
  bumpSessionEpoch(): number;
  checkRateLimit(
    ip: string,
    nowMs: number,
    options?: { trustedDevice?: boolean },
  ): AuthThrottleDecision;
  recordFailure(
    ip: string,
    nowMs: number,
    options?: { trustedDevice?: boolean },
  ): AuthFailureOutcome;
  recordSuccess(ip: string): void;
  clearLockouts(): void;
}

export function computeLockoutSeconds(lockLevel: number): number {
  const index = Math.max(0, Math.min(lockLevel, AUTH_LOCKOUT_BACKOFF_SECONDS.length - 1));
  return AUTH_LOCKOUT_BACKOFF_SECONDS[index] ?? 3600;
}

/**
 * Updates one per-IP failure bucket using exponential backoff without ever locking out the
 * entire admin account globally (avoiding self-DoS when an attacker sprays bad passwords).
 */
export function applyFailureToBucket(
  existing: AuthAttemptState | undefined,
  nowMs: number,
): { next: AuthAttemptState; lockedSeconds?: number } {
  const windowExpired = !existing || nowMs - existing.windowStartMs >= AUTH_FAILURE_WINDOW_MS;
  const baseFailures = windowExpired ? 0 : existing.failures;
  const baseLockLevel =
    !existing || nowMs - existing.lastSeenMs >= 60 * 60 * 1000 ? 0 : existing.lockLevel;
  const failures = baseFailures + 1;
  const windowStartMs = windowExpired ? nowMs : existing.windowStartMs;

  if (failures >= AUTH_MAX_FAILURES_BEFORE_LOCK) {
    const lockedSeconds = computeLockoutSeconds(baseLockLevel);
    return {
      next: {
        windowStartMs: nowMs,
        failures: 0,
        lockLevel: Math.min(baseLockLevel + 1, AUTH_LOCKOUT_BACKOFF_SECONDS.length - 1),
        lockedUntilMs: nowMs + lockedSeconds * 1000,
        lastSeenMs: nowMs,
      },
      lockedSeconds,
    };
  }

  return {
    next: {
      windowStartMs,
      failures,
      lockLevel: baseLockLevel,
      lockedUntilMs: existing && existing.lockedUntilMs > nowMs ? existing.lockedUntilMs : 0,
      lastSeenMs: nowMs,
    },
  };
}

/** Tracks recent global failure timestamps solely for alerting (never blocks login). */
export function updateGlobalFailures(
  timestamps: readonly number[],
  nowMs: number,
): { next: number[]; count: number } {
  const cutoff = nowMs - AUTH_GLOBAL_ALERT_WINDOW_MS;
  const kept = timestamps.filter((ts) => ts >= cutoff);
  kept.push(nowMs);
  // Bound history so sustained spraying cannot grow memory/DB rows without limit.
  const bounded = kept.length > 200 ? kept.slice(kept.length - 200) : kept;
  return { next: bounded, count: bounded.length };
}

const MAX_IN_MEMORY_BUCKETS = 1000;

/** Default in-memory `AdminAuthStore` used in standalone/unit test setups without a database. */
export function createInMemoryAuthStore(): AdminAuthStore {
  let epoch = 0;
  let globalFailures: number[] = [];
  const buckets = new Map<string, AuthAttemptState>();

  const prune = (nowMs: number): void => {
    const cutoff = nowMs - 60 * 60 * 1000;
    for (const [key, state] of buckets) {
      if (state.lockedUntilMs <= nowMs && state.lastSeenMs < cutoff) {
        buckets.delete(key);
      }
    }
    while (buckets.size >= MAX_IN_MEMORY_BUCKETS) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  };

  return {
    getSessionEpoch: () => epoch,
    bumpSessionEpoch: () => {
      epoch += 1;
      return epoch;
    },
    checkRateLimit(ip, nowMs, options) {
      // Trusted devices use a separate scoped key so a sprayed shared NAT IP does not lock out
      // the operator's already-authenticated browser while still limiting bad attempts per device.
      const key = options?.trustedDevice ? `trusted:${ip}` : `ip:${ip}`;
      const bucket = buckets.get(key);
      if (bucket && bucket.lockedUntilMs > nowMs) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((bucket.lockedUntilMs - nowMs) / 1000)),
          reason: 'ip_locked',
        };
      }
      return { allowed: true };
    },
    recordFailure(ip, nowMs, options) {
      prune(nowMs);
      const key = options?.trustedDevice ? `trusted:${ip}` : `ip:${ip}`;
      const { next, lockedSeconds } = applyFailureToBucket(buckets.get(key), nowMs);
      buckets.set(key, next);
      const global = updateGlobalFailures(globalFailures, nowMs);
      globalFailures = global.next;
      return {
        failedCount: lockedSeconds !== undefined ? AUTH_MAX_FAILURES_BEFORE_LOCK : next.failures,
        ...(lockedSeconds !== undefined ? { lockedSeconds } : {}),
        globalRecentFailures: global.count,
      };
    },
    recordSuccess(ip) {
      buckets.delete(`ip:${ip}`);
      buckets.delete(`trusted:${ip}`);
    },
    clearLockouts() {
      buckets.clear();
      globalFailures = [];
    },
  };
}

/** Bounds concurrent CPU-heavy `scrypt` password checks to avoid login DoS. */
export function createPasswordConcurrencyGuard(maxConcurrent = MAX_CONCURRENT_PASSWORD_CHECKS) {
  let active = 0;
  return async <T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> => {
    if (active >= maxConcurrent) return { ok: false };
    active += 1;
    try {
      return { ok: true, value: await fn() };
    } finally {
      active -= 1;
    }
  };
}
