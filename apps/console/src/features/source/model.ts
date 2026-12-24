import type {
  AdminSource,
  GenericMapping,
  SourceAdapter,
  SourceAdapterType,
  SourceAuth,
  SourceInput,
  SourceMode,
} from '@mg/shared/contracts';
import {
  DEFAULT_SOURCE_RATE_LIMIT,
  SOURCE_AUTH_DEFAULTS,
  SOURCE_DEFAULTS,
  SOURCE_REPLY_DEFAULTS,
} from '@mg/shared/contracts';

export const ANDROID_SAMPLE =
  '{\n  "from": "95588",\n  "text": "验证码 482913，请勿泄露",\n  "sentStamp": 1765000000000\n}';

export interface HmacDraft {
  algorithm: 'sha256' | 'sha1' | 'sha512';
  encoding: 'hex' | 'base64';
  payloadMode: 'raw-body' | 'raw-body+ts' | 'query' | 'header';
  payloadHeaderName: string;
  signatureHeader: string;
  signatureQueryParam: string;
  signaturePrefix: string;
  requireTimestamp: boolean;
  timestampHeader: string;
  timestampQueryParam: string;
  timestampToleranceSeconds: string;
  timestampOrder: 'body-first' | 'ts-first';
  timestampSeparator: string;
}

export interface SourceDraft {
  name: string;
  key: string;
  enabled: boolean;
  mode: SourceMode;
  adapterType: SourceAdapterType | 'shoutrrr';
  mapping: Required<Pick<GenericMapping, 'contentPath'>> & GenericMapping;
  authType: SourceAuth['type'];
  secret: string;
  headerName: string;
  queryParam: string;
  hmac: HmacDraft;
  trustedInternal: boolean;
  rateLimit: string;
  rateWindow: string;
  dedupWindow: string;
  dedupHeaderName: string;
  replyStatus: string;
  replyBodyType: 'json' | 'text';
  replyBody: string;
}

const EMPTY_MAPPING: SourceDraft['mapping'] = {
  senderNamePath: '',
  senderAddressPath: '',
  senderPlatformIdPath: '',
  titlePath: '',
  contentPath: SOURCE_DEFAULTS.mappingContentPath,
  occurredAtPath: '',
  tagsPath: '',
  metadataPath: '',
};

const EMPTY_HMAC: HmacDraft = {
  algorithm: SOURCE_AUTH_DEFAULTS.algorithm,
  encoding: SOURCE_AUTH_DEFAULTS.encoding,
  payloadMode: SOURCE_AUTH_DEFAULTS.payloadMode,
  payloadHeaderName: '',
  signatureHeader: SOURCE_AUTH_DEFAULTS.signatureHeader,
  signatureQueryParam: '',
  signaturePrefix: '',
  requireTimestamp: SOURCE_AUTH_DEFAULTS.requireTimestamp,
  timestampHeader: SOURCE_AUTH_DEFAULTS.timestampHeader,
  timestampQueryParam: '',
  timestampToleranceSeconds: String(SOURCE_AUTH_DEFAULTS.timestampToleranceSeconds),
  timestampOrder: SOURCE_AUTH_DEFAULTS.timestampOrder,
  timestampSeparator: SOURCE_AUTH_DEFAULTS.timestampSeparator,
};

export function emptyDraft(): SourceDraft {
  return {
    name: '',
    key: '',
    enabled: SOURCE_DEFAULTS.enabled,
    mode: SOURCE_DEFAULTS.mode,
    adapterType: SOURCE_DEFAULTS.adapterType,
    mapping: { ...EMPTY_MAPPING },
    authType: SOURCE_AUTH_DEFAULTS.type,
    secret: '',
    headerName: SOURCE_AUTH_DEFAULTS.headerName,
    queryParam: SOURCE_AUTH_DEFAULTS.queryParam,
    hmac: { ...EMPTY_HMAC },
    trustedInternal: SOURCE_DEFAULTS.trustedInternal,
    rateLimit: String(DEFAULT_SOURCE_RATE_LIMIT.limit),
    rateWindow: String(DEFAULT_SOURCE_RATE_LIMIT.windowSeconds),
    dedupWindow: String(SOURCE_DEFAULTS.dedupWindowSeconds),
    dedupHeaderName: '',
    replyStatus: String(SOURCE_REPLY_DEFAULTS.status),
    replyBodyType: SOURCE_REPLY_DEFAULTS.bodyType,
    replyBody: '{\n  "ok": true\n}',
  };
}

const SHOUTRRR_MAPPING = { titlePath: 'title', contentPath: 'message' };

export function shoutrrrUrl(hookUrl: string, secret: string): string {
  const url = new URL(hookUrl);
  const transport = url.protocol === 'http:' ? '&disabletls=yes' : '';
  return `generic://${url.host}${url.pathname}?template=json${transport}&@Authorization=Bearer%20${encodeURIComponent(secret)}`;
}

export function sourceFormat({
  adapter,
  auth,
}: Pick<AdminSource, 'adapter' | 'auth'>): SourceDraft['adapterType'] {
  return adapter.type === 'generic_json' &&
    auth.type === 'bearer' &&
    adapter.mapping.contentPath === SHOUTRRR_MAPPING.contentPath &&
    adapter.mapping.titlePath === SHOUTRRR_MAPPING.titlePath &&
    Object.keys(adapter.mapping).length === 2
    ? 'shoutrrr'
    : adapter.type;
}

export function draftFromSource(source: AdminSource): SourceDraft {
  const adapter = source.adapter;
  const mapping =
    adapter.type === 'generic_json' || adapter.type === 'generic_form'
      ? { ...EMPTY_MAPPING, ...adapter.mapping }
      : { ...EMPTY_MAPPING };
  const auth = source.auth;
  return {
    name: source.name,
    key: source.key,
    enabled: source.enabled,
    mode: source.mode,
    adapterType: sourceFormat(source),
    mapping,
    authType: auth.type,
    secret: '',
    headerName: auth.type === 'header_token' ? auth.headerName : SOURCE_AUTH_DEFAULTS.headerName,
    queryParam: auth.type === 'query_token' ? auth.queryParam : SOURCE_AUTH_DEFAULTS.queryParam,
    hmac:
      auth.type === 'hmac'
        ? {
            algorithm: auth.algorithm,
            encoding: auth.encoding,
            payloadMode: auth.payloadMode,
            payloadHeaderName: auth.payloadHeaderName ?? '',
            signatureHeader: auth.signatureHeader,
            signatureQueryParam: auth.signatureQueryParam ?? '',
            signaturePrefix: auth.signaturePrefix ?? '',
            requireTimestamp: auth.payloadMode === 'raw-body+ts' ? true : auth.requireTimestamp,
            timestampHeader: auth.timestampHeader,
            timestampQueryParam: auth.timestampQueryParam ?? '',
            timestampToleranceSeconds: String(auth.timestampToleranceSeconds),
            timestampOrder: auth.timestampOrder,
            timestampSeparator: auth.timestampSeparator,
          }
        : { ...EMPTY_HMAC },
    trustedInternal: source.trustedInternal,
    rateLimit: String(source.rateLimit.limit),
    rateWindow: String(source.rateLimit.windowSeconds),
    dedupWindow: String(source.dedupWindowSeconds),
    dedupHeaderName: source.dedupHeaderName ?? '',
    replyStatus: String(source.reply.status),
    replyBodyType: source.reply.bodyType,
    replyBody:
      source.reply.bodyType === 'text'
        ? typeof source.reply.body === 'string'
          ? source.reply.body
          : ''
        : JSON.stringify(source.reply.body, null, 2),
  };
}

function optionalPath(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function buildAdapter(draft: SourceDraft): SourceAdapter {
  if (draft.adapterType === 'shoutrrr') {
    return { type: 'generic_json', mapping: { ...SHOUTRRR_MAPPING } };
  }
  if (draft.adapterType === 'generic_json' || draft.adapterType === 'generic_form') {
    const mapping = draft.mapping;
    return {
      type: draft.adapterType,
      mapping: {
        ...(optionalPath(mapping.senderNamePath)
          ? { senderNamePath: mapping.senderNamePath?.trim() }
          : {}),
        ...(optionalPath(mapping.senderAddressPath)
          ? { senderAddressPath: mapping.senderAddressPath?.trim() }
          : {}),
        ...(optionalPath(mapping.senderPlatformIdPath)
          ? { senderPlatformIdPath: mapping.senderPlatformIdPath?.trim() }
          : {}),
        ...(optionalPath(mapping.titlePath) ? { titlePath: mapping.titlePath?.trim() } : {}),
        contentPath: mapping.contentPath.trim(),
        ...(optionalPath(mapping.occurredAtPath)
          ? { occurredAtPath: mapping.occurredAtPath?.trim() }
          : {}),
        ...(optionalPath(mapping.tagsPath) ? { tagsPath: mapping.tagsPath?.trim() } : {}),
        ...(optionalPath(mapping.metadataPath)
          ? { metadataPath: mapping.metadataPath?.trim() }
          : {}),
      },
    };
  }
  if (draft.adapterType === 'generic_text') return { type: 'generic_text' };
  return { type: draft.adapterType };
}

function buildAuth(draft: SourceDraft): SourceAuth {
  switch (draft.authType) {
    case 'bearer':
      return { type: 'bearer' };
    case 'header_token':
      return { type: 'header_token', headerName: draft.headerName.trim() };
    case 'query_token':
      return { type: 'query_token', queryParam: draft.queryParam.trim() };
    case 'hmac': {
      const hmac = draft.hmac;
      const requireTimestamp = hmac.payloadMode === 'raw-body+ts' ? true : hmac.requireTimestamp;
      const useQueryTs =
        requireTimestamp && hmac.payloadMode === 'query' && hmac.timestampQueryParam.trim();
      return {
        type: 'hmac',
        algorithm: hmac.algorithm,
        encoding: hmac.encoding,
        payloadMode: hmac.payloadMode,
        ...(hmac.payloadMode === 'header' && hmac.payloadHeaderName.trim()
          ? { payloadHeaderName: hmac.payloadHeaderName.trim() }
          : {}),
        signatureHeader: hmac.signatureHeader.trim(),
        ...(hmac.payloadMode === 'query' && hmac.signatureQueryParam.trim()
          ? { signatureQueryParam: hmac.signatureQueryParam.trim() }
          : {}),
        ...(hmac.signaturePrefix.trim() ? { signaturePrefix: hmac.signaturePrefix.trim() } : {}),
        requireTimestamp,
        timestampHeader:
          !requireTimestamp || useQueryTs
            ? hmac.timestampHeader.trim() || SOURCE_AUTH_DEFAULTS.timestampHeader
            : hmac.timestampHeader.trim(),
        ...(useQueryTs ? { timestampQueryParam: hmac.timestampQueryParam.trim() } : {}),
        timestampToleranceSeconds: requireTimestamp
          ? Number(hmac.timestampToleranceSeconds)
          : SOURCE_AUTH_DEFAULTS.timestampToleranceSeconds,
        timestampUnit: SOURCE_AUTH_DEFAULTS.timestampUnit,
        timestampOrder: hmac.timestampOrder,
        timestampSeparator: hmac.timestampSeparator,
      };
    }
    default:
      return { type: 'none' };
  }
}

export function buildSourcePayload(draft: SourceDraft, replyBody: unknown): SourceInput {
  return {
    key: draft.key.trim(),
    name: draft.name.trim(),
    enabled: draft.enabled,
    mode: draft.mode,
    auth: buildAuth(draft),
    ...(draft.secret.trim() ? { authSecret: draft.secret.trim() } : {}),
    trustedInternal: draft.trustedInternal,
    adapter: buildAdapter(draft),
    rateLimit: { limit: Number(draft.rateLimit), windowSeconds: Number(draft.rateWindow) },
    dedupWindowSeconds: Number(draft.dedupWindow),
    dedupHeaderName: draft.dedupHeaderName.trim() || null,
    reply: {
      status: Number(draft.replyStatus),
      headers: {},
      body: replyBody,
      bodyType: draft.replyBodyType,
    },
  };
}

const SOURCE_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
function randomHex(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function sourceKeyIsValid(key: string): boolean {
  return SOURCE_KEY_PATTERN.test(key.trim());
}

function slugifySourceKey(name: string, maxLength = 48): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
}

/** Derives a memorable key directly from the display name, replacing spaces and special chars with `-`. */
export function keyFromSourceName(
  name: string,
  existingKeys: Iterable<string> = [],
  fallbackSuffix?: string,
): string {
  const taken = new Set(existingKeys);
  const slug = slugifySourceKey(name, 64);
  if (!slug) return generateSourceKey(name, taken, fallbackSuffix);
  if (!taken.has(slug)) return slug;
  for (let n = 2; n < 100; n += 1) {
    const suffix = `-${n}`;
    const candidate = `${slug.slice(0, 64 - suffix.length).replace(/-+$/g, '')}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return generateSourceKey(name, taken, fallbackSuffix);
}

/** Legal, collision-free source key derived from the display name. */
export function generateSourceKey(
  name: string,
  existingKeys: Iterable<string> = [],
  suffix: string = randomHex(4),
): string {
  const taken = new Set(existingKeys);
  const base = slugifySourceKey(name) || 'hook';
  const first = `${base}-${suffix}`.slice(0, 64);
  if (!taken.has(first)) return first;
  for (let n = 2; n < 100; n += 1) {
    const next = `${base}-${suffix}-${n}`.slice(0, 64);
    if (!taken.has(next)) return next;
  }
  return `hook-${randomHex(8)}`;
}

/** New sources start with a generated key and secure Bearer authentication. */
export function createSourceDraft(): SourceDraft {
  return {
    ...emptyDraft(),
    key: generateSourceKey(''),
    adapterType: 'generic_json',
    authType: 'bearer',
  };
}

/** One-line credential hint shown after creation so the sender can be configured. */
export function sourceAuthInfo(auth: SourceAuth, secret: string | null): string | null {
  if (auth.type === 'none') return null;
  const value = secret?.trim() || '<secret>';
  switch (auth.type) {
    case 'bearer':
      return `Authorization: Bearer ${value}`;
    case 'header_token':
      return `${auth.headerName || 'x-webhook-token'}: ${value}`;
    case 'query_token':
      return `?${auth.queryParam || 'token'}=${value}`;
    case 'hmac':
      return `${auth.signatureHeader || 'x-signature'}: <hmac signature> · secret: ${value}`;
    default:
      return null;
  }
}
