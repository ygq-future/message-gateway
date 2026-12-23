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

/**
 * Reads a request body up to `maxBytes` without buffering arbitrarily large payloads into memory.
 * Rejects oversized `Content-Length` upfront and aborts streaming reads as soon as the limit trips.
 */
export async function readBodyWithLimit(request: Request, maxBytes: number): Promise<Buffer> {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new BodyTooLargeError(maxBytes);
    }
  }

  const stream = request.body;
  if (!stream) {
    return Buffer.alloc(0);
  }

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

/** Reads an HTTP response body up to `maxBytes`, aborting streaming reads if exceeded. */
export async function readResponseBodyWithLimit(
  response: Response,
  maxBytes = DEFAULT_OUTBOUND_MAX_RESPONSE_BYTES,
): Promise<Buffer> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new BodyTooLargeError(maxBytes);
    }
  }
  const stream = response.body;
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
