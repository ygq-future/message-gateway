export type RateLimitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

interface WindowBucket {
  windowStartMs: number;
  count: number;
}

const MAX_BUCKETS_BEFORE_SWEEP = 5_000;
const HARD_MAX_BUCKETS = 10_000;

/**
 * In-memory fixed-window limiter keyed by `<sourceKey>:<clientIp>`.
 * Caps total tracked buckets regardless of window duration to bound memory under header/IP floods.
 */
export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, WindowBucket>();
  private lastSweepMs = 0;
  private readonly maxBuckets: number;

  constructor(maxBuckets = HARD_MAX_BUCKETS) {
    this.maxBuckets = maxBuckets;
  }

  check(key: string, limit: number, windowSeconds: number, nowMs: number): RateLimitDecision {
    const windowMs = windowSeconds * 1000;
    if (
      nowMs - this.lastSweepMs >= windowMs ||
      this.buckets.size >= Math.min(MAX_BUCKETS_BEFORE_SWEEP, this.maxBuckets)
    ) {
      this.sweep(nowMs, windowMs);
      this.lastSweepMs = nowMs;
    }

    const existing = this.buckets.get(key);
    if (!existing || nowMs - existing.windowStartMs >= windowMs) {
      if (!existing && this.buckets.size >= this.maxBuckets) {
        this.evictOldest();
      }
      this.buckets.delete(key);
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
    // Refresh insertion order so active keys are retained ahead of idle ones on eviction.
    this.buckets.delete(key);
    this.buckets.set(key, existing);
    return { allowed: true };
  }

  private sweep(nowMs: number, windowMs: number): void {
    for (const [key, bucket] of this.buckets) {
      if (nowMs - bucket.windowStartMs >= windowMs) {
        this.buckets.delete(key);
      }
    }
  }

  private evictOldest(): void {
    const oldest = this.buckets.keys().next().value;
    if (oldest !== undefined) {
      this.buckets.delete(oldest);
    }
  }
}
