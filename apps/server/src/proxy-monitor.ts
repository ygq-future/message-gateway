import { createSilentLogger, type ServiceLogger } from '@mg/shared';
import type {
  BackupProxyTestResponse,
  ProxyHealthSnapshot,
  ProxyHealthState,
  ProxyStatusEntry,
  SystemAlertSummary,
} from '@mg/shared/contracts';
import {
  normalizeHttpProxyUrl,
  preserveRedactedProxyUrl,
  proxyModeOf,
  redactProxyCredentials,
  resolveProxyPatch,
  type ProxyMode,
} from '@mg/shared/proxy';
import { probeHttpProxy, type ProbeHttpProxyOptions } from './backup/proxy-probe';

export const DEFAULT_PROXY_MONITOR_INTERVAL_MS = 60_000;
export const DEFAULT_PROXY_MONITOR_FAILURE_THRESHOLD = 3;
export const DEFAULT_PROXY_MONITOR_RECOVERY_THRESHOLD = 2;
export const DEFAULT_PROXY_CACHE_TTL_MS = 15_000;
export const PROXY_UNAVAILABLE_MESSAGE = '请先配置可用代理或使用直连';

export interface EffectiveProxyCheckResult {
  ok: true;
  proxyUrl: string | null;
}

export interface EffectiveProxyCheckFailure {
  ok: false;
  proxyUrl: string;
  latencyMs: number;
  error: string;
}

/**
 * Checks whether the effective HTTP(S) proxy for a request (`direct` -> null, `inherit` -> global,
 * `custom` -> custom URL) is reachable and healthy before an interactive AI probe runs.
 */
export async function checkEffectiveProxy(options: {
  proxyMode?: string;
  customProxyUrl?: string | null;
  globalProxyUrl: string | null;
  monitor?: ProxyHealthMonitor;
  maxAgeMs?: number;
  probeOptions?: ProbeHttpProxyOptions;
}): Promise<EffectiveProxyCheckResult | EffectiveProxyCheckFailure> {
  const mode = options.proxyMode ?? 'inherit';
  if (mode === 'direct') return { ok: true, proxyUrl: null };
  const effectiveUrl =
    mode === 'custom'
      ? normalizeHttpProxyUrl(options.customProxyUrl)
      : normalizeHttpProxyUrl(options.globalProxyUrl);
  if (!effectiveUrl) {
    if (mode === 'custom') {
      return {
        ok: false,
        proxyUrl: options.customProxyUrl ?? '',
        latencyMs: 0,
        error: 'Custom proxy URL is invalid or missing',
      };
    }
    return { ok: true, proxyUrl: null };
  }

  const probe = options.monitor
    ? await options.monitor.checkUrl(effectiveUrl, {
        maxAgeMs: options.maxAgeMs ?? DEFAULT_PROXY_CACHE_TTL_MS,
        immediateFailure: true,
      })
    : await probeHttpProxy(effectiveUrl, options.probeOptions);

  if (probe.ok) return { ok: true, proxyUrl: effectiveUrl };
  return {
    ok: false,
    proxyUrl: probe.proxyUrl,
    latencyMs: probe.latencyMs,
    error: probe.error ?? 'Proxy probe failed',
  };
}

export type CustomProxyCheckFn = (
  proxyUrl: string,
) => Promise<{ ok: true } | { ok: false; error: string }>;

export type CustomProxyPatchGuardResult =
  | { ok: true; proxyMode: ProxyMode; proxyUrl: string | null; proxyChanged: boolean }
  | { ok: false; kind: 'invalid'; error: string }
  | { ok: false; kind: 'unavailable'; error: string; proxyError: string };

/**
 * Shared custom-proxy patch validation & live reachability guard across AI providers, System One,
 * Chat providers, and Mail accounts: preserves redacted proxy URLs, validates mode/URL invariants,
 * and probes custom proxies whenever the proxy changes or the target is newly enabled.
 */
export async function guardCustomProxyPatch(options: {
  existing: { proxyMode?: string; proxyUrl: string | null; enabled?: boolean };
  patch: { proxyMode?: ProxyMode; proxyUrl?: string | null; enabled?: boolean };
  checkCustomProxy?: CustomProxyCheckFn;
  monitor?: ProxyHealthMonitor;
}): Promise<CustomProxyPatchGuardResult> {
  const existingMode = proxyModeOf(options.existing);
  const resolved = resolveProxyPatch(
    { proxyMode: existingMode, proxyUrl: options.existing.proxyUrl },
    {
      ...(options.patch.proxyMode !== undefined ? { proxyMode: options.patch.proxyMode } : {}),
      ...(options.patch.proxyUrl !== undefined
        ? { proxyUrl: preserveRedactedProxyUrl(options.patch.proxyUrl, options.existing.proxyUrl) }
        : {}),
    },
  );
  if (!resolved.ok) {
    return { ok: false, kind: 'invalid', error: resolved.error };
  }

  const proxyChanged =
    resolved.proxyMode !== existingMode || resolved.proxyUrl !== options.existing.proxyUrl;
  const newlyEnabling = options.patch.enabled === true && options.existing.enabled === false;
  if ((proxyChanged || newlyEnabling) && resolved.proxyMode === 'custom' && resolved.proxyUrl) {
    const monitor = options.monitor;
    const checker: CustomProxyCheckFn | undefined =
      options.checkCustomProxy ??
      (monitor
        ? async (url) => {
            const check = await monitor.checkUrl(url, {
              immediateFailure: true,
              suppressAlerts: true,
            });
            return check.ok
              ? { ok: true as const }
              : { ok: false as const, error: check.error ?? '连接失败' };
          }
        : undefined);
    if (checker) {
      const check = await checker(resolved.proxyUrl);
      if (!check.ok) {
        return {
          ok: false,
          kind: 'unavailable',
          error: `自定义代理不可用，无法保存：${check.error}`,
          proxyError: check.error,
        };
      }
    }
  }

  return {
    ok: true,
    proxyMode: resolved.proxyMode,
    proxyUrl: resolved.proxyUrl,
    proxyChanged,
  };
}

export interface MonitoredProxyRef {
  url: string;
  source: string;
}

export interface ProxyTransitionEvent {
  kind: 'proxy_down' | 'proxy_recovered';
  proxyUrl: string;
  redactedUrl: string;
  sources: string[];
  error?: string;
  latencyMs: number;
}

export interface ProxyHealthMonitorOptions {
  /** Returns every active proxy URL paired with the feature referencing it. */
  listMonitoredProxies: () => MonitoredProxyRef[];
  /** Returns the current redacted global proxy URL (or null for direct). */
  getGlobalProxyUrl: () => string | null;
  /** Returns the latest system alert summary, if any. */
  getLastAlert?: () => SystemAlertSummary | null;
  /** Emitted whenever the monitored snapshot changes. */
  onSnapshotChange?: (snapshot: ProxyHealthSnapshot) => void;
  /** Emitted when a proxy transitions between healthy and unhealthy after debounce. */
  onTransition?: (event: ProxyTransitionEvent) => void;
  intervalMs?: number;
  failureThreshold?: number;
  recoveryThreshold?: number;
  now?: () => number;
  logger?: ServiceLogger;
  probeOptions?: ProbeHttpProxyOptions;
}

interface TrackedEntry {
  rawUrl: string;
  redactedUrl: string;
  state: ProxyHealthState;
  latencyMs: number;
  statusCode?: number;
  error?: string;
  lastCheckedAtMs: number | null;
  unhealthySinceMs: number | null;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  alertedDown: boolean;
  sources: string[];
}

function canonicalProxyKey(rawUrl: string): string | null {
  const normalized = normalizeHttpProxyUrl(rawUrl);
  if (!normalized) return null;
  try {
    return new URL(normalized).href;
  } catch {
    return null;
  }
}

/**
 * Lightweight background health monitor for configured HTTP(S) proxies. Only actively referenced
 * proxy URLs (global + enabled custom nodes) are probed, deduplicated by normalized URL. When no
 * proxy is configured, ticks perform zero network I/O.
 */
export class ProxyHealthMonitor {
  private readonly entries = new Map<string, TrackedEntry>();
  private readonly inFlight = new Map<string, Promise<BackupProxyTestResponse>>();
  private readonly intervalMs: number;
  private readonly failureThreshold: number;
  private readonly recoveryThreshold: number;
  private readonly now: () => number;
  private readonly logger: ServiceLogger;
  private timer: ReturnType<typeof setInterval> | null = null;
  private initialTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshing: Promise<ProxyHealthSnapshot> | null = null;
  private lastCheckedAtMs: number | null = null;
  private stopped = false;

  constructor(private readonly options: ProxyHealthMonitorOptions) {
    this.intervalMs = options.intervalMs ?? DEFAULT_PROXY_MONITOR_INTERVAL_MS;
    this.failureThreshold = options.failureThreshold ?? DEFAULT_PROXY_MONITOR_FAILURE_THRESHOLD;
    this.recoveryThreshold = options.recoveryThreshold ?? DEFAULT_PROXY_MONITOR_RECOVERY_THRESHOLD;
    this.now = options.now ?? (() => Date.now());
    this.logger = options.logger ?? createSilentLogger('proxy-monitor');
  }

  start(): void {
    if (this.timer || this.initialTimer) return;
    this.stopped = false;
    this.syncTrackedEntries();
    this.initialTimer = setTimeout(() => {
      this.initialTimer = null;
      if (!this.stopped) void this.refresh();
    }, 1_500);
    this.initialTimer.unref?.();
    this.timer = setInterval(() => {
      if (!this.stopped) void this.refresh();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Synchronizes tracked URLs without running probes (used on settings read/write). */
  syncTrackedEntries(): void {
    const grouped = new Map<string, { rawUrl: string; sources: string[] }>();
    for (const ref of this.options.listMonitoredProxies()) {
      const key = canonicalProxyKey(ref.url);
      const normalized = normalizeHttpProxyUrl(ref.url);
      if (!key || !normalized) continue;
      const existing = grouped.get(key);
      if (existing) {
        if (!existing.sources.includes(ref.source)) existing.sources.push(ref.source);
      } else {
        grouped.set(key, { rawUrl: normalized, sources: [ref.source] });
      }
    }

    for (const key of this.entries.keys()) {
      if (!grouped.has(key)) this.entries.delete(key);
    }
    for (const [key, info] of grouped) {
      const existing = this.entries.get(key);
      if (existing) {
        existing.sources = info.sources;
      } else {
        this.entries.set(key, {
          rawUrl: info.rawUrl,
          redactedUrl: redactProxyCredentials(info.rawUrl),
          state: 'unknown',
          latencyMs: 0,
          lastCheckedAtMs: null,
          unhealthySinceMs: null,
          consecutiveFailures: 0,
          consecutiveSuccesses: 0,
          alertedDown: false,
          sources: info.sources,
        });
      }
    }
  }

  /** Probes every currently referenced proxy URL in parallel (deduplicated). */
  refresh(): Promise<ProxyHealthSnapshot> {
    if (this.refreshing) return this.refreshing;
    const run = (async () => {
      this.syncTrackedEntries();
      const targets = Array.from(this.entries.keys());
      if (targets.length === 0) {
        const snapshot = this.getSnapshot();
        this.options.onSnapshotChange?.(snapshot);
        return snapshot;
      }
      await Promise.all(
        targets.map((url) => this.probeAndRecord(url, { immediateFailure: false })),
      );
      this.lastCheckedAtMs = this.now();
      const snapshot = this.getSnapshot();
      this.options.onSnapshotChange?.(snapshot);
      return snapshot;
    })();
    const wrapped = run.finally(() => {
      if (this.refreshing === wrapped) this.refreshing = null;
    });
    this.refreshing = wrapped;
    return wrapped;
  }

  /**
   * Probes one proxy URL. When `maxAgeMs` is provided and the cached entry is still fresh,
   * returns the cached result without issuing a new network request.
   */
  async checkUrl(
    rawUrl: string,
    opts?: { maxAgeMs?: number; immediateFailure?: boolean; suppressAlerts?: boolean },
  ): Promise<BackupProxyTestResponse> {
    const key = canonicalProxyKey(rawUrl);
    if (!key) {
      return probeHttpProxy(rawUrl, this.options.probeOptions);
    }

    this.syncTrackedEntries();
    const cached = this.entries.get(key);
    if (
      cached &&
      opts?.maxAgeMs !== undefined &&
      cached.lastCheckedAtMs !== null &&
      cached.state !== 'unknown' &&
      this.now() - cached.lastCheckedAtMs <= opts.maxAgeMs
    ) {
      return {
        ok: cached.state === 'healthy',
        proxyUrl: cached.redactedUrl,
        reachable: cached.statusCode !== undefined || cached.state === 'healthy',
        latencyMs: cached.latencyMs,
        ...(cached.statusCode !== undefined ? { statusCode: cached.statusCode } : {}),
        ...(cached.error !== undefined ? { error: cached.error } : {}),
      };
    }

    return this.probeAndRecord(key, {
      immediateFailure: opts?.immediateFailure ?? true,
      suppressAlerts: opts?.suppressAlerts ?? opts?.immediateFailure ?? true,
    });
  }

  getState(rawUrl: string | null | undefined): ProxyHealthState {
    if (!rawUrl) return 'healthy';
    const key = canonicalProxyKey(rawUrl);
    if (!key) return 'unhealthy';
    return this.entries.get(key)?.state ?? 'unknown';
  }

  getSnapshot(): ProxyHealthSnapshot {
    this.syncTrackedEntries();
    const entries: ProxyStatusEntry[] = Array.from(this.entries.values()).map((entry) => ({
      proxyUrl: entry.redactedUrl,
      state: entry.state,
      latencyMs: entry.latencyMs,
      ...(entry.statusCode !== undefined ? { statusCode: entry.statusCode } : {}),
      ...(entry.error !== undefined ? { error: entry.error } : {}),
      lastCheckedAt:
        entry.lastCheckedAtMs !== null ? new Date(entry.lastCheckedAtMs).toISOString() : null,
      unhealthySince:
        entry.unhealthySinceMs !== null ? new Date(entry.unhealthySinceMs).toISOString() : null,
      consecutiveFailures: entry.consecutiveFailures,
      sources: [...entry.sources],
    }));
    const rawGlobal = this.options.getGlobalProxyUrl();
    return {
      checkedAt:
        this.lastCheckedAtMs !== null ? new Date(this.lastCheckedAtMs).toISOString() : null,
      globalProxyUrl: rawGlobal ? redactProxyCredentials(rawGlobal) : null,
      entries,
      lastAlert: this.options.getLastAlert?.() ?? null,
    };
  }

  private probeAndRecord(
    normalizedUrl: string,
    opts: { immediateFailure: boolean; suppressAlerts?: boolean },
  ): Promise<BackupProxyTestResponse> {
    const existingFlight = this.inFlight.get(normalizedUrl);
    if (existingFlight) return existingFlight;

    const task = (async () => {
      const result = await probeHttpProxy(normalizedUrl, this.options.probeOptions);
      const nowMs = this.now();
      const entry = this.entries.get(normalizedUrl);
      if (!entry) return result;

      entry.lastCheckedAtMs = nowMs;
      entry.latencyMs = result.latencyMs;
      entry.statusCode = result.statusCode;

      if (result.ok) {
        entry.consecutiveFailures = 0;
        entry.consecutiveSuccesses += 1;
        this.lastCheckedAtMs = nowMs;
        const canUpdateState =
          entry.state !== 'unhealthy' ||
          opts.immediateFailure ||
          entry.consecutiveSuccesses >= this.recoveryThreshold;
        if (canUpdateState) {
          entry.state = 'healthy';
          entry.unhealthySinceMs = null;
          entry.error = undefined;
        }
        if (
          entry.alertedDown &&
          !opts.suppressAlerts &&
          entry.consecutiveSuccesses >= this.recoveryThreshold
        ) {
          entry.alertedDown = false;
          this.logger.info('proxy-monitor', 'Proxy recovered', {
            proxyUrl: entry.redactedUrl,
            sources: entry.sources,
            latencyMs: result.latencyMs,
            consecutiveSuccesses: entry.consecutiveSuccesses,
          });
          this.options.onTransition?.({
            kind: 'proxy_recovered',
            proxyUrl: normalizedUrl,
            redactedUrl: entry.redactedUrl,
            sources: [...entry.sources],
            latencyMs: result.latencyMs,
          });
        }
        this.options.onSnapshotChange?.(this.getSnapshot());
        return result;
      }

      entry.consecutiveSuccesses = 0;
      entry.consecutiveFailures += 1;
      entry.error = result.error ?? 'Proxy probe failed';
      this.lastCheckedAtMs = nowMs;
      const shouldMarkDown =
        opts.immediateFailure || entry.consecutiveFailures >= this.failureThreshold;
      if (shouldMarkDown) {
        const wasUnhealthy = entry.state === 'unhealthy';
        entry.state = 'unhealthy';
        if (!entry.unhealthySinceMs) entry.unhealthySinceMs = nowMs;
        if (!entry.alertedDown && !opts.immediateFailure && !opts.suppressAlerts) {
          entry.alertedDown = true;
          this.logger.warn('proxy-monitor', 'Proxy marked unhealthy', {
            proxyUrl: entry.redactedUrl,
            sources: entry.sources,
            consecutiveFailures: entry.consecutiveFailures,
            error: entry.error,
          });
          this.options.onTransition?.({
            kind: 'proxy_down',
            proxyUrl: normalizedUrl,
            redactedUrl: entry.redactedUrl,
            sources: [...entry.sources],
            error: entry.error,
            latencyMs: result.latencyMs,
          });
        } else if (!wasUnhealthy) {
          this.logger.warn('proxy-monitor', 'Proxy probe failed', {
            proxyUrl: entry.redactedUrl,
            sources: entry.sources,
            error: entry.error,
          });
        }
      }
      this.options.onSnapshotChange?.(this.getSnapshot());
      return result;
    })();

    const wrapped = task.finally(() => {
      if (this.inFlight.get(normalizedUrl) === wrapped) {
        this.inFlight.delete(normalizedUrl);
      }
    });
    this.inFlight.set(normalizedUrl, wrapped);
    return wrapped;
  }
}
