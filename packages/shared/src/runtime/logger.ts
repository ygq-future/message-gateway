import type { MiddlewareHandler } from 'hono';
import path from 'node:path';
import { appendLogChunk, resolveLogRotationFromEnv, type LogRotationOptions } from './log-files';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LOG_LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

const SENSITIVE_KEY_RE =
  /secret|token|password|authorization|cookie|encrypt.?key|api.?key|private.?key/i;

const DEFAULT_REPEAT_WINDOW_MS = 60_000;
const DEFAULT_PROBE_LOG_INTERVAL_MS = 60_000;

export interface LogFilePersistOptions extends LogRotationOptions {
  /** Directory receiving `<service>.error.log` (WARN/ERROR mirror). */
  dir: string;
}

export interface LogFileSinkOptions extends LogFilePersistOptions {
  service: string;
}

export interface LogFileSink {
  readonly mainFile: string;
  readonly errorFile: string;
  write(line: string, level: Exclude<LogLevel, 'silent'>): void;
}

export interface LogFields {
  [key: string]: unknown;
}

export interface ServiceLogger {
  readonly service: string;
  readonly level: LogLevel;
  debug(scope: string, message: string, fields?: LogFields): void;
  info(scope: string, message: string, fields?: LogFields): void;
  warn(scope: string, message: string, fields?: LogFields): void;
  error(scope: string, message: string, fields?: LogFields): void;
  /** Emits any pending aggregated repeat summaries; call on shutdown. */
  flush(): void;
}

export interface CreateServiceLoggerOptions {
  service: string;
  level?: LogLevel;
  now?: () => number;
  write?: (line: string, level: Exclude<LogLevel, 'silent'>) => void;
  /**
   * Persists lines to rotating `<service>.log` plus a `<service>.error.log` WARN/ERROR mirror.
   * Defaults to the `MG_LOG_DIR` environment variable when set; pass `false` to disable.
   */
  persist?: boolean | LogFilePersistOptions;
  /** Window for collapsing repeated WARN/ERROR lines; `0` disables aggregation. */
  repeatWindowMs?: number;
}

function resolvePersistOptions(
  service: string,
  persist: boolean | LogFilePersistOptions | undefined,
): LogFileSinkOptions | null {
  if (persist === false) return null;
  if (persist && typeof persist === 'object') return { service, ...persist };
  const dir = Bun.env.MG_LOG_DIR?.trim();
  if (!dir) return null;
  return { service, dir };
}

export function createLogFileSink(options: LogFileSinkOptions): LogFileSink {
  const rotation = resolveLogRotationFromEnv();
  const maxBytes = options.maxBytes ?? rotation.maxBytes;
  const maxFiles = options.maxFiles ?? rotation.maxFiles;
  const mainFile = path.join(options.dir, `${options.service}.log`);
  const errorFile = path.join(options.dir, `${options.service}.error.log`);
  const limits = { maxBytes, maxFiles };
  return {
    mainFile,
    errorFile,
    write(line, level) {
      const chunk = `${line}\n`;
      try {
        appendLogChunk(mainFile, chunk, limits);
        if (level === 'warn' || level === 'error') appendLogChunk(errorFile, chunk, limits);
      } catch (error) {
        console.error('Failed to persist service log', error);
        if (Bun.env.MG_LOG_CONSOLE === '0') console.error(line);
      }
    },
  };
}

export function parseLogLevel(raw: string | undefined, fallback: LogLevel = 'info'): LogLevel {
  if (!raw) return fallback;
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === 'debug' ||
    normalized === 'info' ||
    normalized === 'warn' ||
    normalized === 'error' ||
    normalized === 'silent'
  ) {
    return normalized;
  }
  return fallback;
}

function redactText(value: string): string {
  return value
    .replace(/\/bot[^/\s]+/gi, '/bot<redacted>')
    .replace(/\b(Bearer|QQBot)\s+\S+/gi, '$1 <redacted>');
}

function formatFieldValue(key: string, value: unknown): string {
  if (SENSITIVE_KEY_RE.test(key)) {
    return '"<redacted>"';
  }
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value instanceof Error) {
    return JSON.stringify(redactText(value.message));
  }
  if (typeof value === 'string') {
    const cleaned = redactText(value.replace(/\s+/g, ' ').trim());
    const truncated = cleaned.length > 240 ? `${cleaned.slice(0, 237)}...` : cleaned;
    return /[\s="]/.test(truncated) || truncated.length === 0
      ? JSON.stringify(truncated)
      : truncated;
  }
  try {
    const json = redactText(JSON.stringify(value));
    return json.length > 240 ? `${json.slice(0, 237)}...` : json;
  } catch {
    return '"[unserializable]"';
  }
}

/**
 * Formats an epoch millisecond timestamp in the process's local timezone (OS clock in dev,
 * container `TZ` / `/etc/localtime` in Docker) as an ISO 8601 string with explicit offset.
 */
export function formatLogTimestamp(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0');
  const localOffsetMinutes = -date.getTimezoneOffset();
  const suffix =
    localOffsetMinutes === 0
      ? 'Z'
      : `${localOffsetMinutes > 0 ? '+' : '-'}${pad(Math.floor(Math.abs(localOffsetMinutes) / 60))}:${pad(Math.abs(localOffsetMinutes) % 60)}`;
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${suffix}`
  );
}

export function formatLogLine(
  timestampIso: string,
  level: Exclude<LogLevel, 'silent'>,
  service: string,
  scope: string,
  message: string,
  fields?: LogFields,
): string {
  const levelTag = level.toUpperCase().padEnd(5, ' ');
  const prefix = scope ? `[${service}:${scope}]` : `[${service}]`;
  const safeMessage = redactText(message);
  let suffix = '';
  if (fields) {
    const pairs: string[] = [];
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined) continue;
      pairs.push(`${k}=${formatFieldValue(k, v)}`);
    }
    if (pairs.length > 0) {
      suffix = ` ${pairs.join(' ')}`;
    }
  }
  return `${timestampIso} ${levelTag} ${prefix} ${safeMessage}${suffix}`;
}

export function createServiceLogger(options: CreateServiceLoggerOptions): ServiceLogger {
  const defaultLevel = parseLogLevel(
    Bun.env.MG_LOG_LEVEL,
    Bun.env.NODE_ENV === 'test' ? 'silent' : 'info',
  );
  const level = options.level ?? defaultLevel;
  const minWeight = LOG_LEVEL_WEIGHT[level];
  const now = options.now ?? (() => Date.now());
  const repeatWindowMs = Math.max(0, options.repeatWindowMs ?? DEFAULT_REPEAT_WINDOW_MS);
  const persistOptions = resolvePersistOptions(options.service, options.persist);
  const consoleEnabled = Bun.env.MG_LOG_CONSOLE !== '0';
  let sink: LogFileSink | null | undefined;
  const getSink = (): LogFileSink | null => {
    if (!persistOptions) return null;
    if (sink === undefined) sink = createLogFileSink(persistOptions);
    return sink;
  };
  const write =
    options.write ??
    ((line: string, lvl: Exclude<LogLevel, 'silent'>): void => {
      if (!consoleEnabled) return;
      if (lvl === 'error') {
        console.error(line);
      } else if (lvl === 'warn') {
        console.warn(line);
      } else {
        console.log(line);
      }
    });

  interface RepeatEntry {
    level: Exclude<LogLevel, 'silent'>;
    scope: string;
    message: string;
    fields?: LogFields;
    repeats: number;
    windowStartedAt: number;
    timer: NodeJS.Timeout;
  }
  const repeats = new Map<string, RepeatEntry>();

  const writeLine = (
    lvl: Exclude<LogLevel, 'silent'>,
    scope: string,
    message: string,
    fields?: LogFields,
    repeatCount = 0,
  ): void => {
    const merged = repeatCount > 0 ? { ...fields, repeated: repeatCount } : fields;
    const line = formatLogLine(
      formatLogTimestamp(now()),
      lvl,
      options.service,
      scope,
      message,
      merged,
    );
    write(line, lvl);
    getSink()?.write(line, lvl);
  };

  const finish = (key: string, entry: RepeatEntry): void => {
    clearTimeout(entry.timer);
    repeats.delete(key);
    if (entry.repeats)
      writeLine(entry.level, entry.scope, entry.message, entry.fields, entry.repeats);
  };

  const emit = (
    lvl: Exclude<LogLevel, 'silent'>,
    scope: string,
    message: string,
    fields?: LogFields,
  ): void => {
    if (LOG_LEVEL_WEIGHT[lvl] < minWeight) return;
    if (repeatWindowMs > 0 && (lvl === 'warn' || lvl === 'error')) {
      const detail = fields?.error ?? fields?.code ?? fields?.status ?? fields?.statusCode;
      const key = `${lvl}\u0000${scope}\u0000${message}\u0000${formatFieldValue('detail', detail)}`;
      const at = now();
      const pending = repeats.get(key);
      if (pending) {
        if (at - pending.windowStartedAt <= repeatWindowMs) {
          pending.repeats += 1;
          return;
        }
        finish(key, pending);
      }
      // Bound cardinality even when request paths or error messages vary per request.
      if (repeats.size >= 256) {
        const oldest = repeats.entries().next().value;
        if (oldest) finish(...oldest);
      }
      writeLine(lvl, scope, message, fields);
      const timer = setTimeout(() => {
        const entry = repeats.get(key);
        if (entry) finish(key, entry);
      }, repeatWindowMs);
      timer.unref();
      repeats.set(key, {
        level: lvl,
        scope,
        message,
        fields,
        repeats: 0,
        windowStartedAt: at,
        timer,
      });
      return;
    }
    writeLine(lvl, scope, message, fields);
  };

  return {
    service: options.service,
    level,
    debug: (scope, message, fields) => emit('debug', scope, message, fields),
    info: (scope, message, fields) => emit('info', scope, message, fields),
    warn: (scope, message, fields) => emit('warn', scope, message, fields),
    error: (scope, message, fields) => emit('error', scope, message, fields),
    flush() {
      for (const [key, entry] of repeats) finish(key, entry);
    },
  };
}

export function createSilentLogger(service: string): ServiceLogger {
  return createServiceLogger({ service, level: 'silent' });
}

export interface RequestLoggerOptions {
  logger: ServiceLogger;
  now?: () => number;
  /**
   * Successful GET probes matching these patterns collapse into one sampled `debug` line per
   * interval instead of one line per hit. Defaults cover health checks, console polling and
   * browser probes.
   */
  probePathPatterns?: readonly RegExp[];
  /** Minimum gap between sampled probe debug lines per path; defaults to one minute. */
  probeLogIntervalMs?: number;
}

const DEFAULT_PROBE_PATH_PATTERNS: readonly RegExp[] = [
  /^\/api\/health$/,
  /^\/health$/,
  /^\/api\/auth\/status$/,
  /^\/api\/providers$/,
  /^\/api\/channels$/,
  /^\/api\/overview$/,
  /^\/api\/deliveries$/,
  /^\/api\/settings$/,
  /^\/api\/binding-sessions\/[^/]+$/,
  /^\/favicon\.ico$/,
  /^\/\.well-known\/appspecific\/com\.chrome\.devtools\.json$/,
];

/**
 * Hono middleware that logs every HTTP request by outcome:
 * - normal responses (2xx/3xx) at `debug`; probe/polling GETs are sampled to one line per interval
 * - 4xx at `warn`, 5xx and unhandled errors at `error` (kept intact and aggregated by the logger)
 */
export function createRequestLoggerMiddleware(options: RequestLoggerOptions): MiddlewareHandler {
  const now = options.now ?? (() => Date.now());
  const probePatterns = options.probePathPatterns ?? DEFAULT_PROBE_PATH_PATTERNS;
  const probeIntervalMs = Math.max(0, options.probeLogIntervalMs ?? DEFAULT_PROBE_LOG_INTERVAL_MS);
  const probes = new Map<RegExp, { suppressed: number; lastLoggedAt: number | null }>();

  return async (c, next) => {
    const startedAt = now();
    const method = c.req.method;
    const urlPath = c.req.path;

    try {
      await next();
    } catch (err) {
      const durationMs = Math.max(0, now() - startedAt);
      options.logger.error('http', `${method} ${urlPath} unhandled error`, {
        durationMs,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }

    const status = c.res.status;
    const durationMs = Math.max(0, now() - startedAt);

    if (status >= 500) {
      options.logger.error('http', `${method} ${urlPath}`, { status, durationMs });
      return;
    }
    const browserProbe =
      status === 404 &&
      method === 'GET' &&
      (urlPath === '/favicon.ico' ||
        urlPath === '/.well-known/appspecific/com.chrome.devtools.json');
    if (status >= 400 && !browserProbe) {
      options.logger.warn('http', `${method} ${urlPath}`, { status, durationMs });
      return;
    }

    if (options.logger.level !== 'debug') return;
    const pattern = method === 'GET' && probePatterns.find((re) => re.test(urlPath));
    if (!pattern) {
      options.logger.debug('http', `${method} ${urlPath}`, { status, durationMs });
      return;
    }

    const at = now();
    const probe = probes.get(pattern) ?? { suppressed: 0, lastLoggedAt: null };
    if (probe.lastLoggedAt !== null && at - probe.lastLoggedAt < probeIntervalMs) {
      probe.suppressed += 1;
      probes.set(pattern, probe);
      return;
    }
    options.logger.debug('http', `${method} ${urlPath}`, {
      status,
      durationMs,
      ...(probe.suppressed > 0 ? { suppressed: probe.suppressed } : {}),
    });
    probes.set(pattern, { suppressed: 0, lastLoggedAt: at });
  };
}
