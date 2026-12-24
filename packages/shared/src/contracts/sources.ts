import { z } from 'zod';
import { DEFAULT_HMAC_TOLERANCE_SECONDS } from '../defaults';
import {
  DEFAULT_SOURCE_RATE_LIMIT,
  SOURCE_AUTH_DEFAULTS,
  SOURCE_REPLY_DEFAULTS,
} from './hub-defaults';
import type { PlaceholderType } from './hub-types';
import type { MailDedupSettings } from './index';
import type { AiReadinessState } from './ai-routing';

export const sourceModeSchema = z.enum(['pipeline', 'reply']);
export type SourceMode = z.infer<typeof sourceModeSchema>;
export const REDACTION_CATEGORIES = ['gitleaks', 'cn_privacy', 'custom'] as const;
export type RedactionCategory = (typeof REDACTION_CATEGORIES)[number];
export const RULE_VALIDATORS = ['none', 'cn_id', 'luhn'] as const;
export type RuleValidator = (typeof RULE_VALIDATORS)[number];

export interface OverviewResponse {
  ok: true;
  hours: number;
  since: number;
  audits: {
    ingress: number;
    filtered: number;
    degraded: number;
    dispatched: number;
    suppressed: number;
    dropped: number;
    dispatchFailed: number;
    unrouted: number;
  };
  aiMasterEnabled: boolean;
  aiReadiness?: AiReadinessState;
  counts: {
    sources: number;
    sourcesEnabled: number;
    redactionRules: number;
    aiProviders: number;
    routingRules: number;
  };
  settings: { messageRetentionDays: number };
}

export const sourceAuthSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({ type: z.literal('bearer') }),
  z.object({
    type: z.literal('header_token'),
    headerName: z.string().trim().min(1).max(128).default(SOURCE_AUTH_DEFAULTS.headerName),
  }),
  z.object({
    type: z.literal('query_token'),
    queryParam: z.string().trim().min(1).max(128).default(SOURCE_AUTH_DEFAULTS.queryParam),
  }),
  z.object({
    type: z.literal('hmac'),
    algorithm: z.enum(['sha256', 'sha1', 'sha512']).default(SOURCE_AUTH_DEFAULTS.algorithm),
    encoding: z.enum(['hex', 'base64']).default(SOURCE_AUTH_DEFAULTS.encoding),
    payloadMode: z
      .enum(['raw-body', 'raw-body+ts', 'query', 'header'])
      .default(SOURCE_AUTH_DEFAULTS.payloadMode),
    payloadHeaderName: z.string().trim().min(1).max(128).optional(),
    signatureHeader: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .default(SOURCE_AUTH_DEFAULTS.signatureHeader),
    signatureQueryParam: z.string().trim().min(1).max(128).optional(),
    signaturePrefix: z.string().max(32).optional(),
    requireTimestamp: z.boolean().default(SOURCE_AUTH_DEFAULTS.requireTimestamp),
    timestampHeader: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .default(SOURCE_AUTH_DEFAULTS.timestampHeader),
    timestampQueryParam: z.string().trim().min(1).max(128).optional(),
    timestampToleranceSeconds: z
      .number()
      .int()
      .min(1)
      .max(86_400)
      .default(DEFAULT_HMAC_TOLERANCE_SECONDS),
    timestampUnit: z.enum(['auto', 's', 'ms', 'iso']).default(SOURCE_AUTH_DEFAULTS.timestampUnit),
    timestampOrder: z.enum(['body-first', 'ts-first']).default(SOURCE_AUTH_DEFAULTS.timestampOrder),
    timestampSeparator: z.string().max(8).default(SOURCE_AUTH_DEFAULTS.timestampSeparator),
  }),
]);
export type SourceAuth = z.infer<typeof sourceAuthSchema>;
export type SourceAuthNone = Extract<SourceAuth, { type: 'none' }>;
export type SourceAuthBearer = Extract<SourceAuth, { type: 'bearer' }>;
export type SourceAuthHeaderToken = Extract<SourceAuth, { type: 'header_token' }>;
export type SourceAuthQueryToken = Extract<SourceAuth, { type: 'query_token' }>;
export type SourceAuthHmac = Extract<SourceAuth, { type: 'hmac' }>;

export const sourceRateLimitSchema = z.object({
  limit: z.number().int().min(1).max(1_000_000).default(DEFAULT_SOURCE_RATE_LIMIT.limit),
  windowSeconds: z
    .number()
    .int()
    .min(1)
    .max(86_400)
    .default(DEFAULT_SOURCE_RATE_LIMIT.windowSeconds),
});
export type SourceRateLimit = z.infer<typeof sourceRateLimitSchema>;

export const genericMappingSchema = z.object({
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

export const sourceReplySchema = z
  .object({
    status: z.number().int().min(200).max(599).default(SOURCE_REPLY_DEFAULTS.status),
    headers: z.record(z.string().min(1), z.string()).default(SOURCE_REPLY_DEFAULTS.headers),
    body: z.unknown().default(SOURCE_REPLY_DEFAULTS.body),
    bodyType: z.enum(['json', 'text']).default(SOURCE_REPLY_DEFAULTS.bodyType),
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
  .default(SOURCE_REPLY_DEFAULTS);
export type SourceReply = z.infer<typeof sourceReplySchema>;

export interface AdminSource {
  id: string;
  key: string;
  name: string;
  enabled: boolean;
  mode: SourceMode;
  auth: SourceAuth;
  hasAuthSecret: boolean;
  trustedInternal: boolean;
  adapter: SourceAdapter;
  rateLimit: { limit: number; windowSeconds: number };
  dedupWindowSeconds: number;
  dedupHeaderName: string | null;
  reply: SourceReply;
  createdAt: string;
  updatedAt: string;
}

export interface SourceInput {
  key: string;
  name: string;
  enabled: boolean;
  mode: SourceMode;
  auth: SourceAuth;
  authSecret?: string;
  trustedInternal: boolean;
  adapter: SourceAdapter;
  rateLimit: { limit: number; windowSeconds: number };
  dedupWindowSeconds: number;
  dedupHeaderName?: string | null;
  reply: SourceReply;
}

export interface PausedSourceNotification {
  sourceRef: string;
  paused: boolean;
  pausedAt: string | null;
  updatedAt: string;
}

export interface RedactionRule {
  id: string;
  key: string;
  name: string;
  description: string;
  category: RedactionCategory;
  placeholderType: PlaceholderType;
  pattern: string;
  flags: string;
  validator: RuleValidator;
  captureGroup: number;
  enabled: boolean;
  builtIn: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface RedactionRuleInput {
  name: string;
  description: string;
  placeholderType: PlaceholderType;
  pattern: string;
  flags: string;
  validator: RuleValidator;
  captureGroup: number;
  enabled: boolean;
  sortOrder: number;
}

export interface RedactionTestResult {
  ok: true;
  text: string;
  spans: Array<{
    start: number;
    end: number;
    type: PlaceholderType;
    placeholder: string;
    ruleId: string;
    ruleKey: string;
  }>;
  matchCount: number;
}

export interface HubSettings {
  ok: true;
  defaultProxyUrl: string | null;
  messageRetentionDays: number;
}

export interface MailDedupSettingsResponse {
  ok: true;
  settings: MailDedupSettings;
  todayCount: number;
}

export const networkModeSchema = z.enum(['loopback', 'lan', 'all', 'custom']);
export type NetworkMode = z.infer<typeof networkModeSchema>;

export interface NetworkInterfaceAddress {
  name: string;
  address: string;
}

export interface HubNetworkState {
  ok: true;
  mode: NetworkMode;
  port: number;
  interfaceName: string | null;
  address: string | null;
  customBindHost: string | null;
  externalBaseUrl: string | null;
  interfaces: NetworkInterfaceAddress[];
  selectedInterface: NetworkInterfaceAddress | null;
  bindHost: string;
  publicBaseUrl: string;
  adminPort: number;
  stale: boolean;
  staleReason: 'interface_missing' | 'address_changed' | null;
  restartRequired: boolean;
}

export interface NetworkUpdateInput {
  mode: NetworkMode;
  port: number;
  interfaceName?: string | null;
  address?: string | null;
  customBindHost?: string | null;
  externalBaseUrl?: string | null;
}
