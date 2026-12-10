import type { MiddlewareHandler } from 'hono';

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
}

export interface CreateServiceLoggerOptions {
  service: string;
  level?: LogLevel;
  now?: () => number;
  write?: (line: string, level: Exclude<LogLevel, 'silent'>) => void;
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
  const write =
    options.write ??
    ((line, lvl) => {
      if (lvl === 'error') {
        console.error(line);
      } else if (lvl === 'warn') {
        console.warn(line);
      } else {
        console.log(line);
      }
    });

  const emit = (
    lvl: Exclude<LogLevel, 'silent'>,
    scope: string,
    message: string,
    fields?: LogFields,
  ): void => {
    if (LOG_LEVEL_WEIGHT[lvl] < minWeight) return;
    const line = formatLogLine(
      new Date(now()).toISOString(),
      lvl,
      options.service,
      scope,
      message,
      fields,
    );
    write(line, lvl);
  };

  return {
    service: options.service,
    level,
    debug: (scope, message, fields) => emit('debug', scope, message, fields),
    info: (scope, message, fields) => emit('info', scope, message, fields),
    warn: (scope, message, fields) => emit('warn', scope, message, fields),
    error: (scope, message, fields) => emit('error', scope, message, fields),
  };
}

export function createSilentLogger(service: string): ServiceLogger {
  return createServiceLogger({ service, level: 'silent' });
}

export interface RequestLoggerOptions {
  logger: ServiceLogger;
  now?: () => number;
  /** Paths whose successful 2xx GET requests are logged at `debug` instead of `info`. */
  quietGetPathPatterns?: readonly RegExp[];
}

const DEFAULT_QUIET_GET_PATTERNS: readonly RegExp[] = [
  /^\/api\/health$/,
  /^\/health$/,
  /^\/api\/binding-sessions\/[^/]+$/,
];

/**
 * Hono middleware that logs API / internal HTTP requests with method, path, status, and latency.
 * Static SPA asset hits are logged only at `debug` or when returning HTTP >= 400.
 */
export function createRequestLoggerMiddleware(options: RequestLoggerOptions): MiddlewareHandler {
  const now = options.now ?? (() => Date.now());
  const quietPatterns = options.quietGetPathPatterns ?? DEFAULT_QUIET_GET_PATTERNS;

  return async (c, next) => {
    const startedAt = now();
    const method = c.req.method;
    const urlPath = c.req.path;
    const isApiLike =
      urlPath.startsWith('/api/') ||
      urlPath.startsWith('/internal/') ||
      urlPath.startsWith('/hooks/') ||
      urlPath === '/health';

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
    if (status >= 400) {
      options.logger.warn('http', `${method} ${urlPath}`, { status, durationMs });
      return;
    }
    if (!isApiLike) {
      options.logger.debug('http', `${method} ${urlPath}`, { status, durationMs });
      return;
    }
    if (method === 'GET' && quietPatterns.some((re) => re.test(urlPath))) {
      options.logger.debug('http', `${method} ${urlPath}`, { status, durationMs });
      return;
    }
    options.logger.info('http', `${method} ${urlPath}`, { status, durationMs });
  };
}
