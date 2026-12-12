import type {
  AdminSource,
  GenericMapping,
  SourceAdapter,
  SourceAdapterType,
  SourceAuth,
  SourceInput,
  SourceMode,
  SourceType,
} from '../../api';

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
  timestampHeader: string;
  timestampQueryParam: string;
  timestampToleranceSeconds: string;
  timestampUnit: 'auto' | 's' | 'ms' | 'iso';
  timestampOrder: 'body-first' | 'ts-first';
  timestampSeparator: string;
}

export interface SourceDraft {
  name: string;
  key: string;
  enabled: boolean;
  sourceType: SourceType;
  mode: SourceMode;
  adapterType: SourceAdapterType;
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
  retainRawPayload: boolean;
  rawRetentionDays: string;
}

const EMPTY_MAPPING: SourceDraft['mapping'] = {
  senderNamePath: '',
  senderAddressPath: '',
  senderPlatformIdPath: '',
  titlePath: '',
  contentPath: 'content',
  occurredAtPath: '',
  tagsPath: '',
  metadataPath: '',
};

const EMPTY_HMAC: HmacDraft = {
  algorithm: 'sha256',
  encoding: 'hex',
  payloadMode: 'raw-body',
  payloadHeaderName: '',
  signatureHeader: 'x-signature',
  signatureQueryParam: '',
  signaturePrefix: '',
  timestampHeader: 'x-timestamp',
  timestampQueryParam: '',
  timestampToleranceSeconds: '300',
  timestampUnit: 'auto',
  timestampOrder: 'body-first',
  timestampSeparator: '.',
};

export function emptyDraft(): SourceDraft {
  return {
    name: '',
    key: '',
    enabled: true,
    sourceType: 'webhook',
    mode: 'pipeline',
    adapterType: 'android_income_sms_gateway_webhook',
    mapping: { ...EMPTY_MAPPING },
    authType: 'none',
    secret: '',
    headerName: 'x-webhook-token',
    queryParam: 'token',
    hmac: { ...EMPTY_HMAC },
    trustedInternal: false,
    rateLimit: '120',
    rateWindow: '60',
    dedupWindow: '300',
    dedupHeaderName: '',
    replyStatus: '200',
    replyBodyType: 'json',
    replyBody: '{\n  "ok": true\n}',
    retainRawPayload: false,
    rawRetentionDays: '7',
  };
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
    sourceType: source.sourceType,
    mode: source.mode,
    adapterType: adapter.type,
    mapping,
    authType: auth.type,
    secret: '',
    headerName: auth.type === 'header_token' ? auth.headerName : 'x-webhook-token',
    queryParam: auth.type === 'query_token' ? auth.queryParam : 'token',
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
            timestampHeader: auth.timestampHeader,
            timestampQueryParam: auth.timestampQueryParam ?? '',
            timestampToleranceSeconds: String(auth.timestampToleranceSeconds),
            timestampUnit: auth.timestampUnit,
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
    retainRawPayload: source.retainRawPayload,
    rawRetentionDays: String(source.rawRetentionDays),
  };
}

function optionalPath(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function buildAdapter(draft: SourceDraft): SourceAdapter {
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
        timestampHeader: hmac.timestampHeader.trim(),
        ...(hmac.payloadMode === 'query' && hmac.timestampQueryParam.trim()
          ? { timestampQueryParam: hmac.timestampQueryParam.trim() }
          : {}),
        timestampToleranceSeconds: Number(hmac.timestampToleranceSeconds),
        timestampUnit: hmac.timestampUnit,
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
    sourceType: draft.sourceType,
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
    retainRawPayload: draft.retainRawPayload,
    rawRetentionDays: Number(draft.rawRetentionDays),
  };
}
