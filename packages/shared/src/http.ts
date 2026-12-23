import type { Context, MiddlewareHandler } from 'hono';
import type { z } from 'zod';
import { INGRESS_LIMITS } from './contracts/limits';

export const DEFAULT_OUTBOUND_MAX_RESPONSE_BYTES = INGRESS_LIMITS.outboundMaxResponseBytes;
export const ADMIN_CONSOLE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

/** Flattens Zod validation errors into the API `issues` payload shape. */
export function formatZodIssues(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
}

export class BodyTooLargeError extends Error {
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`Request body exceeds limit of ${maxBytes} bytes`);
    this.name = 'BodyTooLargeError';
    this.maxBytes = maxBytes;
  }
}

async function readStreamWithLimit(
  headers: Headers,
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Buffer> {
  const contentLengthHeader = headers.get('content-length');
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await stream?.cancel().catch(() => undefined);
      throw new BodyTooLargeError(maxBytes);
    }
  }
  if (!stream) return Buffer.alloc(0);

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new BodyTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

/**
 * Reads a request body up to `maxBytes` without buffering arbitrarily large payloads into memory.
 * Rejects oversized `Content-Length` upfront and aborts streaming reads as soon as the limit trips.
 */
export async function readBodyWithLimit(request: Request, maxBytes: number): Promise<Buffer> {
  return readStreamWithLimit(request.headers, request.body, maxBytes);
}

/** Reads an HTTP response body up to `maxBytes`, aborting streaming reads if exceeded. */
export async function readResponseBodyWithLimit(
  response: Response,
  maxBytes = DEFAULT_OUTBOUND_MAX_RESPONSE_BYTES,
): Promise<Buffer> {
  return readStreamWithLimit(response.headers, response.body, maxBytes);
}

/** Reads an HTTP response body as UTF-8 text within `maxBytes`. */
export async function readResponseTextWithLimit(
  response: Response,
  maxBytes = DEFAULT_OUTBOUND_MAX_RESPONSE_BYTES,
): Promise<string> {
  const buf = await readResponseBodyWithLimit(response, maxBytes);
  return buf.toString('utf8');
}

/** Safely parses a JSON response body within `maxBytes`. */
export async function readResponseJsonWithLimit(
  response: Response,
  maxBytes = DEFAULT_OUTBOUND_MAX_RESPONSE_BYTES,
): Promise<unknown> {
  const text = await readResponseTextWithLimit(response, maxBytes);
  return JSON.parse(text) as unknown;
}

/** Applies standard defensive HTTP response headers (with optional CSP and HSTS). */
export function createSecurityHeadersMiddleware(options?: {
  hsts?: boolean;
  csp?: string;
}): MiddlewareHandler {
  return async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (options?.csp) {
      c.header('Content-Security-Policy', options.csp);
    }
    if (options?.hsts) {
      c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
  };
}

const STATE_CHANGING_METHODS: Record<string, true> = {
  POST: true,
  PUT: true,
  PATCH: true,
  DELETE: true,
};

/**
 * Rejects cross-origin browser state-changing requests to defend cookie-authenticated APIs against
 * CSRF in addition to `SameSite=Lax`. Non-browser callers without `Origin` or cross-site fetch
 * metadata remain allowed.
 */
export function createCsrfOriginMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    if (!STATE_CHANGING_METHODS[c.req.method.toUpperCase()]) {
      await next();
      return undefined;
    }
    const origin = c.req.header('origin');
    if (origin) {
      let originHost: string;
      try {
        originHost = new URL(origin).host.toLowerCase();
      } catch {
        return c.json({ ok: false, error: 'Cross-origin request rejected' }, 403);
      }
      const reqHost = (c.req.header('host') ?? new URL(c.req.url).host).toLowerCase();
      if (originHost !== reqHost) {
        return c.json({ ok: false, error: 'Cross-origin request rejected' }, 403);
      }
      await next();
      return undefined;
    }
    const fetchSite = c.req.header('sec-fetch-site')?.toLowerCase();
    if (fetchSite === 'cross-site') {
      return c.json({ ok: false, error: 'Cross-site request rejected' }, 403);
    }
    await next();
    return undefined;
  };
}

/** Safely parses a JSON request body; returns `undefined` on malformed JSON. */
export async function readJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

export type ParseResult<T> = { ok: true; data: T } | { ok: false; response: Response };

/**
 * Reads and Zod-validates a JSON request body, returning a standard 400 JSON error response on
 * failure. With `allowEmpty: true`, an empty/whitespace body validates as `{}` while malformed
 * non-empty JSON returns `'Invalid JSON request body'`.
 */
export async function parseJsonBody<TSchema extends z.ZodType>(
  c: Context,
  schema: TSchema,
  errorMessage: string,
  options?: { allowEmpty?: boolean; code?: string },
): Promise<ParseResult<z.infer<TSchema>>> {
  const codeField = options?.code ? { code: options.code } : {};
  let raw: unknown;
  if (options?.allowEmpty) {
    const text = await c.req.text();
    if (text.trim().length === 0) {
      raw = {};
    } else {
      try {
        raw = JSON.parse(text);
      } catch {
        return {
          ok: false,
          response: c.json({ ok: false, ...codeField, error: 'Invalid JSON request body' }, 400),
        };
      }
    }
  } else {
    raw = await readJsonBody(c);
    if (raw === undefined) {
      return {
        ok: false,
        response: c.json({ ok: false, ...codeField, error: 'Invalid JSON request body' }, 400),
      };
    }
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: c.json(
        { ok: false, ...codeField, error: errorMessage, issues: formatZodIssues(parsed.error) },
        400,
      ),
    };
  }
  return { ok: true, data: parsed.data };
}

/** Zod-validates query string parameters, returning a standard 400 JSON error response on failure. */
export function parseQuery<TSchema extends z.ZodType>(
  c: Context,
  schema: TSchema,
  errorMessage: string,
): ParseResult<z.infer<TSchema>> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) {
    return {
      ok: false,
      response: c.json(
        { ok: false, error: errorMessage, issues: formatZodIssues(parsed.error) },
        400,
      ),
    };
  }
  return { ok: true, data: parsed.data };
}
