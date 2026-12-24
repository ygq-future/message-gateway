import { DEFAULT_HMAC_TOLERANCE_SECONDS } from '../defaults';
import { createHmac } from 'node:crypto';
import { constantTimeEqual } from './crypto';

export type HmacAlgorithm = 'sha256' | 'sha1' | 'sha512';
export type HmacEncoding = 'hex' | 'base64';
export type HmacPayloadMode = 'raw-body' | 'raw-body+ts' | 'query' | 'header';
export type HmacTimestampUnit = 'auto' | 's' | 'ms' | 'iso';
export type HmacTimestampOrder = 'body-first' | 'ts-first';

export type HeaderLookup = Headers | Record<string, string | undefined>;
export type QueryLookup = URLSearchParams | string | Record<string, string | undefined>;

export interface HmacPayloadOptions {
  payloadMode: HmacPayloadMode;
  rawBody?: string | Uint8Array;
  headers?: HeaderLookup;
  query?: QueryLookup;
  /** Header name whose value is signed when `payloadMode === 'header'`. */
  payloadHeaderName?: string;
  /** Explicit timestamp value (overrides header/query lookup). */
  timestamp?: string | number;
  /** Header name holding timestamp for `raw-body+ts` or anti-replay verification. */
  timestampHeader?: string;
  /** Query parameter holding timestamp for `raw-body+ts` or anti-replay verification. */
  timestampQueryParam?: string;
  /** Separator inserted between body and timestamp in `raw-body+ts` mode. Defaults to `'.'`. */
  timestampSeparator?: string;
  /** Join order for `raw-body+ts` mode. Defaults to `'body-first'` (`<body><sep><ts>`). */
  timestampOrder?: HmacTimestampOrder;
  /** Query param name excluded from canonical query payload when `payloadMode === 'query'`. */
  signatureQueryParam?: string;
  /** Whether to sort query entries lexicographically in `query` mode. Defaults to `true`. */
  sortQueryParams?: boolean;
}

export interface ComputeInboundHmacOptions extends HmacPayloadOptions {
  secret: string | Uint8Array;
  algorithm: HmacAlgorithm;
  encoding?: HmacEncoding;
  /** Optional prefix prepended to the encoded digest (e.g. `'sha256='`, `'v1='`). */
  signaturePrefix?: string;
}

export interface VerifyInboundHmacOptions extends ComputeInboundHmacOptions {
  /** Direct signature value (overrides `signatureHeader` / `signatureQueryParam`). */
  signature?: string;
  /** Header name holding the inbound signature. */
  signatureHeader?: string;
  /** Enforce timestamp validation even when `payloadMode !== 'raw-body+ts'`. */
  requireTimestamp?: boolean;
  /** Anti-replay window in seconds (symmetric past/future tolerance). Defaults to `300`. */
  toleranceSeconds?: number;
  /** Timestamp parsing mode. Defaults to `'auto'` (detects epoch s, epoch ms, or ISO-8601). */
  timestampUnit?: HmacTimestampUnit;
  /** Reference epoch ms for deterministic testing. Defaults to `Date.now()`. */
  now?: number;
}

export type HmacFailureReason =
  | 'missing_secret'
  | 'missing_signature'
  | 'invalid_prefix'
  | 'missing_payload'
  | 'timestamp_missing'
  | 'timestamp_invalid'
  | 'timestamp_expired'
  | 'timestamp_future'
  | 'signature_mismatch';

export type HmacVerifyResult =
  | { ok: true; algorithm: HmacAlgorithm; timestampMs?: number }
  | { ok: false; reason: HmacFailureReason; message: string };

const EPOCH_MS_THRESHOLD = 1e12;

function getHeaderValue(
  headers: HeaderLookup | undefined,
  name: string | undefined,
): string | undefined {
  if (!headers || !name) return undefined;
  if (headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return value;
    }
  }
  return undefined;
}

function toSearchParams(query: QueryLookup | undefined): URLSearchParams | undefined {
  if (query === undefined) return undefined;
  if (query instanceof URLSearchParams) return new URLSearchParams(query);
  if (typeof query === 'string') {
    const trimmed = query.startsWith('?') ? query.slice(1) : query;
    return new URLSearchParams(trimmed);
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.append(key, value);
  }
  return params;
}

function getQueryValue(
  query: QueryLookup | undefined,
  name: string | undefined,
): string | undefined {
  if (!query || !name) return undefined;
  const params = toSearchParams(query);
  return params?.get(name) ?? undefined;
}

function toBytes(input: string | Uint8Array): Buffer {
  if (typeof input === 'string') return Buffer.from(input, 'utf8');
  return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
}

function resolveRawTimestamp(options: HmacPayloadOptions): string | undefined {
  if (options.timestamp !== undefined) {
    return String(options.timestamp).trim();
  }
  const fromHeader = getHeaderValue(options.headers, options.timestampHeader);
  if (fromHeader !== undefined) return fromHeader.trim();
  const fromQuery = getQueryValue(options.query, options.timestampQueryParam);
  if (fromQuery !== undefined) return fromQuery.trim();
  return undefined;
}

function parseTimestampMs(raw: string, unit: HmacTimestampUnit): number | null {
  if (raw.length === 0) return null;

  if (unit === 'iso') {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }

  if (/^-?\d+(?:\.\d+)?$/.test(raw)) {
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return null;
    if (unit === 's') return Math.round(num * 1000);
    if (unit === 'ms') return Math.round(num);
    return num >= EPOCH_MS_THRESHOLD ? Math.round(num) : Math.round(num * 1000);
  }

  if (unit === 'auto') {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function buildCanonicalQueryPayload(
  query: QueryLookup | undefined,
  excludeParam: string | undefined,
  sortParams: boolean,
): Buffer | null {
  const params = toSearchParams(query);
  if (!params) return null;

  const entries: [string, string][] = [];
  for (const [key, value] of params.entries()) {
    if (excludeParam && key === excludeParam) continue;
    entries.push([key, value]);
  }
  if (sortParams) {
    entries.sort(([ka, va], [kb, vb]) => {
      if (ka !== kb) return ka < kb ? -1 : 1;
      return va < vb ? -1 : va > vb ? 1 : 0;
    });
  }

  const out = new URLSearchParams();
  for (const [key, value] of entries) {
    out.append(key, value);
  }
  return Buffer.from(out.toString(), 'utf8');
}

function buildSignedPayload(
  options: HmacPayloadOptions,
  rawTimestamp: string | undefined,
):
  | { ok: true; payload: Buffer }
  | { ok: false; reason: 'missing_payload' | 'timestamp_missing'; message: string } {
  switch (options.payloadMode) {
    case 'raw-body': {
      if (options.rawBody === undefined) {
        return {
          ok: false,
          reason: 'missing_payload',
          message: 'Missing rawBody for HMAC signing',
        };
      }
      return { ok: true, payload: toBytes(options.rawBody) };
    }
    case 'raw-body+ts': {
      if (options.rawBody === undefined) {
        return {
          ok: false,
          reason: 'missing_payload',
          message: 'Missing rawBody for HMAC signing',
        };
      }
      if (!rawTimestamp) {
        return {
          ok: false,
          reason: 'timestamp_missing',
          message: 'Missing timestamp required for raw-body+ts HMAC signing',
        };
      }
      const sep = options.timestampSeparator ?? '.';
      const bodyBytes = toBytes(options.rawBody);
      const sepBytes = Buffer.from(sep, 'utf8');
      const tsBytes = Buffer.from(rawTimestamp, 'utf8');
      const payload =
        options.timestampOrder === 'ts-first'
          ? Buffer.concat([tsBytes, sepBytes, bodyBytes])
          : Buffer.concat([bodyBytes, sepBytes, tsBytes]);
      return { ok: true, payload };
    }
    case 'query': {
      const payload = buildCanonicalQueryPayload(
        options.query,
        options.signatureQueryParam,
        options.sortQueryParams ?? true,
      );
      if (payload === null) {
        return {
          ok: false,
          reason: 'missing_payload',
          message: 'Missing query parameters for HMAC signing',
        };
      }
      return { ok: true, payload };
    }
    case 'header': {
      const headerValue = getHeaderValue(options.headers, options.payloadHeaderName);
      if (headerValue === undefined) {
        return {
          ok: false,
          reason: 'missing_payload',
          message: `Missing header "${options.payloadHeaderName ?? '(unspecified)'}" for HMAC signing`,
        };
      }
      return { ok: true, payload: Buffer.from(headerValue, 'utf8') };
    }
  }
}

/**
 * Computes an inbound-compatible HMAC signature string (optionally prefixed) using the same
 * payload construction rules as `verifyInboundHmac`.
 */
export function computeInboundHmac(options: ComputeInboundHmacOptions): string {
  const secretBytes = toBytes(options.secret);
  if (secretBytes.length === 0) {
    throw new Error('HMAC secret must not be empty');
  }
  const rawTimestamp = resolveRawTimestamp(options);
  const built = buildSignedPayload(options, rawTimestamp);
  if (!built.ok) {
    throw new Error(built.message);
  }
  const encoding = options.encoding ?? 'hex';
  const digest = createHmac(options.algorithm, secretBytes).update(built.payload).digest(encoding);
  return `${options.signaturePrefix ?? ''}${digest}`;
}

/**
 * Universal inbound webhook HMAC verifier supporting SHA-256/SHA-1/SHA-512, hex/base64/prefixed
 * signatures, `raw-body`/`raw-body+ts`/`query`/`header` payload modes, timestamp anti-replay
 * checks, and constant-time comparison.
 */
export function verifyInboundHmac(options: VerifyInboundHmacOptions): HmacVerifyResult {
  const secretBytes = toBytes(options.secret);
  if (secretBytes.length === 0) {
    return { ok: false, reason: 'missing_secret', message: 'HMAC secret is empty' };
  }

  const providedSignature =
    options.signature ??
    getHeaderValue(options.headers, options.signatureHeader) ??
    getQueryValue(options.query, options.signatureQueryParam);

  if (!providedSignature || providedSignature.trim().length === 0) {
    return { ok: false, reason: 'missing_signature', message: 'Inbound HMAC signature is missing' };
  }

  const enforceTimestamp =
    options.payloadMode === 'raw-body+ts'
      ? true
      : options.requireTimestamp === false
        ? false
        : options.requireTimestamp === true ||
          options.timestamp !== undefined ||
          options.timestampHeader !== undefined ||
          options.timestampQueryParam !== undefined;
  const rawTimestamp = enforceTimestamp ? resolveRawTimestamp(options) : undefined;

  let timestampMs: number | undefined;
  if (enforceTimestamp) {
    if (!rawTimestamp) {
      return { ok: false, reason: 'timestamp_missing', message: 'Inbound timestamp is missing' };
    }
    const parsed = parseTimestampMs(rawTimestamp, options.timestampUnit ?? 'auto');
    if (parsed === null) {
      return { ok: false, reason: 'timestamp_invalid', message: 'Inbound timestamp is invalid' };
    }
    const toleranceSec = options.toleranceSeconds ?? DEFAULT_HMAC_TOLERANCE_SECONDS;
    if (!Number.isFinite(toleranceSec) || toleranceSec < 0) {
      return { ok: false, reason: 'timestamp_invalid', message: 'Invalid anti-replay tolerance' };
    }
    const nowMs = options.now ?? Date.now();
    const toleranceMs = toleranceSec * 1000;
    if (nowMs - parsed > toleranceMs) {
      return {
        ok: false,
        reason: 'timestamp_expired',
        message: 'Inbound timestamp is older than the allowed anti-replay window',
      };
    }
    if (parsed - nowMs > toleranceMs) {
      return {
        ok: false,
        reason: 'timestamp_future',
        message: 'Inbound timestamp exceeds future clock-skew tolerance',
      };
    }
    timestampMs = parsed;
  }

  const built = buildSignedPayload(options, rawTimestamp);
  if (!built.ok) {
    return built;
  }

  const prefix = options.signaturePrefix ?? '';
  let candidateDigest = providedSignature.trim();
  if (prefix.length > 0) {
    if (!candidateDigest.startsWith(prefix)) {
      return {
        ok: false,
        reason: 'invalid_prefix',
        message: `Signature missing required prefix "${prefix}"`,
      };
    }
    candidateDigest = candidateDigest.slice(prefix.length);
  }

  const encoding = options.encoding ?? 'hex';
  const expectedDigest = createHmac(options.algorithm, secretBytes)
    .update(built.payload)
    .digest(encoding);

  const matched =
    encoding === 'hex'
      ? constantTimeEqual(candidateDigest.toLowerCase(), expectedDigest.toLowerCase())
      : constantTimeEqual(candidateDigest, expectedDigest);

  if (!matched) {
    return {
      ok: false,
      reason: 'signature_mismatch',
      message: 'HMAC signature verification failed',
    };
  }

  return timestampMs === undefined
    ? { ok: true, algorithm: options.algorithm }
    : { ok: true, algorithm: options.algorithm, timestampMs };
}
