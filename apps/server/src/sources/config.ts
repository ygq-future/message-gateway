import { z } from 'zod';
import type { $RefinementCtx } from 'zod/v4/core';
import {
  DEFAULT_SOURCE_RATE_LIMIT,
  SOURCE_ADAPTER_TYPES,
  SOURCE_AUTH_DEFAULTS,
  SOURCE_DEFAULTS,
  sourceAdapterSchema,
  sourceAuthSchema,
  sourceModeSchema,
  sourceRateLimitSchema,
  sourceReplySchema,
  type GenericMapping,
  type SourceAdapter,
  type SourceAuth,
  type SourceMode,
  type SourceRateLimit,
  type SourceReply,
} from '@mg/shared/contracts';
import type { SourceRow } from '../db/schema';

export const SOURCE_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export {
  sourceAdapterSchema,
  sourceAuthSchema,
  sourceModeSchema,
  sourceRateLimitSchema,
  sourceReplySchema,
  type GenericMapping,
  type SourceAdapter,
  type SourceAuth,
  type SourceMode,
  type SourceRateLimit,
  type SourceReply,
};

const sourceAuthTypeSchema = z.enum(['none', 'bearer', 'header_token', 'query_token', 'hmac']);

/** Storage payload excludes `type`; the `auth_type` column is the single source of truth. */
export function sourceAuthConfigStorage(auth: SourceAuth): Record<string, unknown> {
  const { type: _type, ...rest } = auth;
  return rest;
}

const sourceAdapterTypeSchema = z.enum(SOURCE_ADAPTER_TYPES);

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
  enabled: z.boolean().default(SOURCE_DEFAULTS.enabled),
  mode: sourceModeSchema.default(SOURCE_DEFAULTS.mode),
  auth: sourceAuthSchema.default({ type: SOURCE_AUTH_DEFAULTS.type }),
  trustedInternal: z.boolean().default(SOURCE_DEFAULTS.trustedInternal),
  adapter: sourceAdapterSchema,
  rateLimit: sourceRateLimitSchema.default(DEFAULT_SOURCE_RATE_LIMIT),
  dedupWindowSeconds: z
    .number()
    .int()
    .min(0)
    .max(604_800)
    .default(SOURCE_DEFAULTS.dedupWindowSeconds),
  dedupHeaderName: z.string().trim().min(1).max(128).nullable().optional(),
  reply: sourceReplySchema,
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
  key: sourceDefinitionObjectSchema.shape.key.optional(),
  name: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  mode: sourceModeSchema.optional(),
  auth: sourceAuthSchema.optional(),
  authSecret: z.string().trim().min(1).max(4096).optional(),
  trustedInternal: z.boolean().optional(),
  adapter: sourceAdapterSchema.optional(),
  rateLimit: sourceRateLimitSchema.optional(),
  dedupWindowSeconds: z.number().int().min(0).max(604_800).optional(),
  dedupHeaderName: z.string().trim().min(1).max(128).nullable().optional(),
  reply: sourceReplySchema.optional(),
});
export type UpdateSourceInput = z.infer<typeof updateSourceSchema>;

export interface SourceConfig {
  id: string;
  key: string;
  name: string;
  enabled: boolean;
  mode: SourceMode;
  auth: SourceAuth;
  secretEnc: string | null;
  trustedInternal: boolean;
  adapter: SourceAdapter;
  rateLimit: SourceRateLimit;
  dedupWindowSeconds: number;
  dedupHeaderName: string | null;
  reply: SourceReply;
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
    mode: sourceModeSchema.parse(row.mode),
    auth,
    secretEnc: row.secretEnc,
    trustedInternal: row.trustedInternal,
    adapter,
    rateLimit,
    dedupWindowSeconds: row.dedupWindowSeconds,
    dedupHeaderName: row.dedupHeaderName,
    reply,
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
    mode: source.mode,
    auth: source.auth,
    hasAuthSecret: source.secretEnc !== null,
    trustedInternal: source.trustedInternal,
    adapter: source.adapter,
    rateLimit: source.rateLimit,
    dedupWindowSeconds: source.dedupWindowSeconds,
    dedupHeaderName: source.dedupHeaderName,
    reply: source.reply,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
  };
}
