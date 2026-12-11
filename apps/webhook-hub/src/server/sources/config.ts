import { sourceTypeSchema, type SourceType } from '@mg/shared';
import { z } from 'zod';
import type { $RefinementCtx } from 'zod/v4/core';
import type { SourceRow } from '../db/schema';

export const SOURCE_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export const sourceModeSchema = z.enum(['pipeline', 'reply']);
export type SourceMode = z.infer<typeof sourceModeSchema>;

export const sourceAuthSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({ type: z.literal('bearer') }),
  z.object({
    type: z.literal('header_token'),
    headerName: z.string().trim().min(1).max(128).default('x-webhook-token'),
  }),
  z.object({
    type: z.literal('query_token'),
    queryParam: z.string().trim().min(1).max(128).default('token'),
  }),
  z.object({
    type: z.literal('hmac'),
    algorithm: z.enum(['sha256', 'sha1', 'sha512']).default('sha256'),
    encoding: z.enum(['hex', 'base64']).default('hex'),
    payloadMode: z.enum(['raw-body', 'raw-body+ts', 'query', 'header']).default('raw-body'),
    payloadHeaderName: z.string().trim().min(1).max(128).optional(),
    signatureHeader: z.string().trim().min(1).max(128).default('x-signature'),
    signatureQueryParam: z.string().trim().min(1).max(128).optional(),
    signaturePrefix: z.string().max(32).optional(),
    timestampHeader: z.string().trim().min(1).max(128).default('x-timestamp'),
    timestampQueryParam: z.string().trim().min(1).max(128).optional(),
    timestampToleranceSeconds: z.number().int().min(1).max(86_400).default(300),
    timestampUnit: z.enum(['auto', 's', 'ms', 'iso']).default('auto'),
    timestampOrder: z.enum(['body-first', 'ts-first']).default('body-first'),
    timestampSeparator: z.string().min(1).max(8).default('.'),
  }),
]);
export type SourceAuth = z.infer<typeof sourceAuthSchema>;

const sourceAuthTypeSchema = z.enum(['none', 'bearer', 'header_token', 'query_token', 'hmac']);

/** Storage payload excludes `type`; the `auth_type` column is the single source of truth. */
export function sourceAuthConfigStorage(auth: SourceAuth): Record<string, unknown> {
  const { type: _type, ...rest } = auth;
  return rest;
}

export const sourceRateLimitSchema = z.object({
  limit: z.number().int().min(1).max(1_000_000).default(120),
  windowSeconds: z.number().int().min(1).max(86_400).default(60),
});
export type SourceRateLimit = z.infer<typeof sourceRateLimitSchema>;

export const DEFAULT_SOURCE_RATE_LIMIT: SourceRateLimit = { limit: 120, windowSeconds: 60 };

export const sourceReplySchema = z
  .object({
    status: z.number().int().min(200).max(599).default(200),
    headers: z.record(z.string().min(1), z.string()).default({}),
    body: z.unknown().default({ ok: true }),
    bodyType: z.enum(['json', 'text']).default('json'),
  })
  .superRefine((value, ctx) => {
    if (value.bodyType === 'text' && typeof value.body !== 'string') {
      ctx.addIssue({
        code: 'custom',
        path: ['body'],
        message: 'Text reply bodies must be strings',
      });
    }
  })
  .default({ status: 200, headers: {}, body: { ok: true }, bodyType: 'json' });
export type SourceReply = z.infer<typeof sourceReplySchema>;

const genericMappingSchema = z.object({
  senderNamePath: z.string().trim().min(1).max(256).optional(),
  senderAddressPath: z.string().trim().min(1).max(256).optional(),
  senderPlatformIdPath: z.string().trim().min(1).max(256).optional(),
  titlePath: z.string().trim().min(1).max(256).optional(),
  contentPath: z.string().trim().min(1).max(256),
  occurredAtPath: z.string().trim().min(1).max(256).optional(),
  tagsPath: z.string().trim().min(1).max(256).optional(),
  metadataPath: z.string().trim().min(1).max(256).optional(),
});
export type GenericMapping = z.infer<typeof genericMappingSchema>;

export const sourceAdapterSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('android_income_sms_gateway_webhook') }),
  z.object({ type: z.literal('mail_collector') }),
  z.object({ type: z.literal('generic_json'), mapping: genericMappingSchema }),
  z.object({ type: z.literal('generic_form'), mapping: genericMappingSchema }),
  z.object({
    type: z.literal('generic_text'),
    title: z.string().max(500).optional(),
    senderName: z.string().max(256).optional(),
    senderAddress: z.string().max(256).optional(),
    senderPlatformId: z.string().max(256).optional(),
    occurredAt: z.union([z.string(), z.number()]).optional(),
  }),
]);
export type SourceAdapter = z.infer<typeof sourceAdapterSchema>;

const sourceAdapterTypeSchema = z.enum([
  'android_income_sms_gateway_webhook',
  'mail_collector',
  'generic_json',
  'generic_form',
  'generic_text',
]);

/** Storage payload excludes `type`; the `adapter_type` column is the single source of truth. */
export function sourceAdapterConfigStorage(adapter: SourceAdapter): Record<string, unknown> {
  const { type: _type, ...rest } = adapter;
  return rest;
}

export const sourceDefinitionObjectSchema = z.object({
  key: z
    .string()
    .trim()
    .regex(SOURCE_KEY_RE, 'Source key must match ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$'),
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean().default(true),
  sourceType: sourceTypeSchema.default('webhook'),
  mode: sourceModeSchema.default('pipeline'),
  auth: sourceAuthSchema.default({ type: 'none' }),
  trustedInternal: z.boolean().default(false),
  adapter: sourceAdapterSchema,
  rateLimit: sourceRateLimitSchema.default(DEFAULT_SOURCE_RATE_LIMIT),
  dedupWindowSeconds: z.number().int().min(0).max(604_800).default(300),
  dedupHeaderName: z.string().trim().min(1).max(128).nullable().optional(),
  reply: sourceReplySchema,
  retainRawPayload: z.boolean().default(false),
  rawRetentionDays: z.number().int().min(1).max(30).default(7),
});

type SourceDefinition = z.infer<typeof sourceDefinitionObjectSchema>;

function addTrustedInternalIssue(value: SourceDefinition, ctx: $RefinementCtx): void {
  if (value.auth.type === 'none' && !value.trustedInternal) {
    ctx.addIssue({
      code: 'custom',
      path: ['trustedInternal'],
      message: 'Unauthenticated sources must be explicitly flagged as trusted internal sources',
    });
  }
}

export const sourceDefinitionSchema =
  sourceDefinitionObjectSchema.superRefine(addTrustedInternalIssue);

export const createSourceSchema = sourceDefinitionObjectSchema
  .extend({
    authSecret: z.string().trim().min(1).max(4096).optional(),
  })
  .superRefine((value, ctx) => {
    addTrustedInternalIssue(value, ctx);
    if (value.auth.type !== 'none' && !value.authSecret) {
      ctx.addIssue({
        code: 'custom',
        path: ['authSecret'],
        message: 'authSecret is required for authenticated sources',
      });
    }
  });
export type CreateSourceInput = z.infer<typeof createSourceSchema>;

export const updateSourceSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  sourceType: sourceTypeSchema.optional(),
  mode: sourceModeSchema.optional(),
  auth: sourceAuthSchema.optional(),
  authSecret: z.string().trim().min(1).max(4096).optional(),
  trustedInternal: z.boolean().optional(),
  adapter: sourceAdapterSchema.optional(),
  rateLimit: sourceRateLimitSchema.optional(),
  dedupWindowSeconds: z.number().int().min(0).max(604_800).optional(),
  dedupHeaderName: z.string().trim().min(1).max(128).nullable().optional(),
  reply: sourceReplySchema.optional(),
  retainRawPayload: z.boolean().optional(),
  rawRetentionDays: z.number().int().min(1).max(30).optional(),
});
export type UpdateSourceInput = z.infer<typeof updateSourceSchema>;

export interface SourceConfig {
  id: string;
  key: string;
  name: string;
  enabled: boolean;
  sourceType: SourceType;
  mode: SourceMode;
  auth: SourceAuth;
  secretEnc: string | null;
  trustedInternal: boolean;
  adapter: SourceAdapter;
  rateLimit: SourceRateLimit;
  dedupWindowSeconds: number;
  dedupHeaderName: string | null;
  reply: SourceReply;
  retainRawPayload: boolean;
  rawRetentionDays: number;
  createdAt: string;
  updatedAt: string;
}

function parseJsonColumn<T>(raw: string, schema: z.ZodType<T>, column: string): T {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in sources.${column}`, { cause: err });
  }
  const parsed = schema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new Error(`Invalid stored source configuration in sources.${column}`);
  }
  return parsed.data;
}

export function rowToSourceConfig(row: SourceRow): SourceConfig {
  const storedAuth = parseJsonColumn(
    row.authConfigJson,
    z.record(z.string(), z.unknown()),
    'auth_config_json',
  );
  const storedAdapter = parseJsonColumn(
    row.adapterConfigJson,
    z.record(z.string(), z.unknown()),
    'adapter_config_json',
  );
  const auth = sourceAuthSchema.parse({
    ...storedAuth,
    type: sourceAuthTypeSchema.parse(row.authType),
  });
  const adapter = sourceAdapterSchema.parse({
    ...storedAdapter,
    type: sourceAdapterTypeSchema.parse(row.adapterType),
  });
  const rateLimit = parseJsonColumn(row.rateLimitJson, sourceRateLimitSchema, 'rate_limit_json');
  const reply = parseJsonColumn(row.replyConfigJson, sourceReplySchema, 'reply_config_json');

  return {
    id: row.id,
    key: row.key,
    name: row.name,
    enabled: row.enabled,
    sourceType: sourceTypeSchema.parse(row.sourceType),
    mode: sourceModeSchema.parse(row.mode),
    auth,
    secretEnc: row.secretEnc,
    trustedInternal: row.trustedInternal,
    adapter,
    rateLimit,
    dedupWindowSeconds: row.dedupWindowSeconds,
    dedupHeaderName: row.dedupHeaderName,
    reply,
    retainRawPayload: row.retainRawPayload,
    rawRetentionDays: row.rawRetentionDays,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Admin representation that never exposes encrypted or plaintext auth secrets. */
export function toAdminSource(source: SourceConfig) {
  return {
    id: source.id,
    key: source.key,
    name: source.name,
    enabled: source.enabled,
    sourceType: source.sourceType,
    mode: source.mode,
    auth: source.auth,
    hasAuthSecret: source.secretEnc !== null,
    trustedInternal: source.trustedInternal,
    adapter: source.adapter,
    rateLimit: source.rateLimit,
    dedupWindowSeconds: source.dedupWindowSeconds,
    dedupHeaderName: source.dedupHeaderName,
    reply: source.reply,
    retainRawPayload: source.retainRawPayload,
    rawRetentionDays: source.rawRetentionDays,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
  };
}
