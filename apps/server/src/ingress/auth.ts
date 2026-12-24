import { constantTimeEqual, verifyInboundHmac } from '@mg/shared';
import type { SourceAuth } from '../sources/config';

export interface AuthMaterial {
  headers: Headers;
  query: URLSearchParams;
  rawBody: Buffer;
  nowMs: number;
}

export type SourceAuthResult = { ok: true } | { ok: false; reason: string };

function extractBearerToken(headers: Headers): string | undefined {
  const header = headers.get('authorization');
  if (!header) return undefined;
  return /^Bearer\s+(\S+)$/i.exec(header)?.[1];
}

function verifyToken(provided: string | undefined, expected: string): SourceAuthResult {
  if (!provided || provided.length === 0) {
    return { ok: false, reason: 'missing_token' };
  }
  return constantTimeEqual(provided, expected)
    ? { ok: true }
    : { ok: false, reason: 'invalid_token' };
}

function verifyHmacAuth(
  auth: Extract<SourceAuth, { type: 'hmac' }>,
  secret: string,
  material: AuthMaterial,
): SourceAuthResult {
  const enforceTimestamp = auth.payloadMode === 'raw-body+ts' || auth.requireTimestamp;
  const result = verifyInboundHmac({
    secret,
    algorithm: auth.algorithm,
    encoding: auth.encoding,
    payloadMode: auth.payloadMode,
    payloadHeaderName: auth.payloadHeaderName,
    rawBody: material.rawBody,
    headers: material.headers,
    query: material.query,
    signatureHeader: auth.signatureHeader,
    signatureQueryParam: auth.signatureQueryParam,
    signaturePrefix:
      auth.signaturePrefix && auth.signaturePrefix.length > 0 ? auth.signaturePrefix : undefined,
    requireTimestamp: enforceTimestamp,
    ...(enforceTimestamp
      ? {
          timestampHeader: auth.timestampHeader,
          timestampQueryParam: auth.timestampQueryParam,
          timestampUnit: auth.timestampUnit,
          toleranceSeconds: auth.timestampToleranceSeconds,
        }
      : {}),
    ...(auth.payloadMode === 'raw-body+ts'
      ? {
          timestampOrder: auth.timestampOrder,
          timestampSeparator: auth.timestampSeparator,
        }
      : {}),
    now: material.nowMs,
  });

  return result.ok ? { ok: true } : { ok: false, reason: result.reason };
}

export function authenticateSource(
  auth: SourceAuth,
  secret: string | null,
  trustedInternal: boolean,
  material: AuthMaterial,
): SourceAuthResult {
  switch (auth.type) {
    case 'none':
      return trustedInternal
        ? { ok: true }
        : { ok: false, reason: 'unauthenticated_source_not_trusted' };
    case 'bearer':
      return secret
        ? verifyToken(extractBearerToken(material.headers), secret)
        : { ok: false, reason: 'missing_secret' };
    case 'header_token':
      return secret
        ? verifyToken(material.headers.get(auth.headerName) ?? undefined, secret)
        : { ok: false, reason: 'missing_secret' };
    case 'query_token':
      return secret
        ? verifyToken(material.query.get(auth.queryParam) ?? undefined, secret)
        : { ok: false, reason: 'missing_secret' };
    case 'hmac':
      return secret
        ? verifyHmacAuth(auth, secret, material)
        : { ok: false, reason: 'missing_secret' };
  }
}
