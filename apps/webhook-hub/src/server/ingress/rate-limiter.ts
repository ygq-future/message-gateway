export type RateLimitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

interface WindowBucket {
  windowStartMs: number;
  count: number;
}

const MAX_BUCKETS_BEFORE_SWEEP = 5_000;

/**
 * In-memory fixed-window limiter keyed by `<sourceKey>:<clientIp>`.
 * Buckets are process-local and reset on restart; persisted counters are not required for ingress abuse control.
 */
export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, WindowBucket>();
  private lastSweepMs = 0;

  check(key: string, limit: number, windowSeconds: number, nowMs: number): RateLimitDecision {
    const windowMs = windowSeconds * 1000;
    if (nowMs - this.lastSweepMs >= windowMs) {
      this.sweep(nowMs, windowMs);
      this.lastSweepMs = nowMs;
    }

    const existing = this.buckets.get(key);
    if (!existing || nowMs - existing.windowStartMs >= windowMs) {
      this.buckets.set(key, { windowStartMs: nowMs, count: 1 });
      return { allowed: true };
    }

    if (existing.count >= limit) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((existing.windowStartMs + windowMs - nowMs) / 1000),
        ),
      };
    }

    existing.count += 1;
    return { allowed: true };
  }

  private sweep(nowMs: number, windowMs: number): void {
    if (this.buckets.size < MAX_BUCKETS_BEFORE_SWEEP) return;
    for (const [key, bucket] of this.buckets) {
      if (nowMs - bucket.windowStartMs >= windowMs) {
        this.buckets.delete(key);
      }
    }
  }
}
