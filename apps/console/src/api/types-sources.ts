import type { MailDedupSettings } from '@mg/shared/contracts';
import type { PlaceholderType } from '@mg/shared/contracts';
import type { AiReadinessState } from './types-ai-routing';

export type SourceType = 'email' | 'sms' | 'webhook' | 'custom';
export type SourceMode = 'pipeline' | 'reply';
export type RedactionCategory = 'gitleaks' | 'cn_privacy' | 'custom';
export type RuleValidator = 'none' | 'cn_id' | 'luhn';
export interface AuthStatus {
  ok: true;
  authenticated: boolean;
  needsPasswordSetup: boolean;
  mode: 'production' | 'local';
  mfaRequired?: boolean;
  mfaEnabled?: boolean;
}

export interface TwoFactorStatus {
  ok: true;
  enabled: boolean;
  enabledAt: string | null;
  remainingRecoveryCodes: number;
}

export interface TwoFactorSetupResponse {
  ok: true;
  secret: string;
  otpauthUri: string;
  expiresAt: string;
}

export interface TwoFactorRecoveryResponse {
  ok: true;
  recoveryCodes: string[];
  remainingRecoveryCodes: number;
}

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
  /** Durable internal-mail queue depth and callbacks Mail has not confirmed yet. */
  counts: {
    sources: number;
    sourcesEnabled: number;
    redactionRules: number;
    aiProviders: number;
    routingRules: number;
  };
  settings: { auditRetentionDays: number };
}

export interface SourceAuthNone {
  type: 'none';
}
export interface SourceAuthBearer {
  type: 'bearer';
}
export interface SourceAuthHeaderToken {
  type: 'header_token';
  headerName: string;
}
export interface SourceAuthQueryToken {
  type: 'query_token';
  queryParam: string;
}
export interface SourceAuthHmac {
  type: 'hmac';
  algorithm: 'sha256' | 'sha1' | 'sha512';
  encoding: 'hex' | 'base64';
  payloadMode: 'raw-body' | 'raw-body+ts' | 'query' | 'header';
  payloadHeaderName?: string;
  signatureHeader: string;
  signatureQueryParam?: string;
  signaturePrefix?: string;
  timestampHeader: string;
  timestampQueryParam?: string;
  timestampToleranceSeconds: number;
  timestampUnit: 'auto' | 's' | 'ms' | 'iso';
  timestampOrder: 'body-first' | 'ts-first';
  timestampSeparator: string;
}
export type SourceAuth =
  SourceAuthNone | SourceAuthBearer | SourceAuthHeaderToken | SourceAuthQueryToken | SourceAuthHmac;

export interface GenericMapping {
  senderNamePath?: string;
  senderAddressPath?: string;
  senderPlatformIdPath?: string;
  titlePath?: string;
  contentPath: string;
  occurredAtPath?: string;
  tagsPath?: string;
  metadataPath?: string;
}

export type SourceAdapter =
  | { type: 'android_income_sms_gateway_webhook' }
  | { type: 'generic_json'; mapping: GenericMapping }
  | { type: 'generic_form'; mapping: GenericMapping }
  | {
      type: 'generic_text';
      title?: string;
      senderName?: string;
      senderAddress?: string;
      senderPlatformId?: string;
      occurredAt?: string | number;
    };
export type SourceAdapterType = SourceAdapter['type'];

export interface SourceReply {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  bodyType: 'json' | 'text';
}

export interface AdminSource {
  id: string;
  key: string;
  name: string;
  enabled: boolean;
  sourceType: SourceType;
  mode: SourceMode;
  auth: SourceAuth;
  hasAuthSecret: boolean;
  trustedInternal: boolean;
  adapter: SourceAdapter;
  rateLimit: { limit: number; windowSeconds: number };
  dedupWindowSeconds: number;
  dedupHeaderName: string | null;
  reply: SourceReply;
  retainRawPayload: boolean;
  rawRetentionDays: number;
  createdAt: string;
  updatedAt: string;
}

export interface SourceInput {
  key: string;
  name: string;
  enabled: boolean;
  sourceType: SourceType;
  mode: SourceMode;
  auth: SourceAuth;
  authSecret?: string;
  trustedInternal: boolean;
  adapter: SourceAdapter;
  rateLimit: { limit: number; windowSeconds: number };
  dedupWindowSeconds: number;
  dedupHeaderName?: string | null;
  reply: SourceReply;
  retainRawPayload: boolean;
  rawRetentionDays: number;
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
  auditRetentionDays: number;
  internalMailRetention: {
    retainRawPayload: boolean;
    rawRetentionDays: number;
    sourceSpecific?: boolean;
  };
}

export interface MailDedupSettingsResponse {
  ok: true;
  settings: MailDedupSettings;
  todayCount: number;
}

export type NetworkMode = 'loopback' | 'lan' | 'all' | 'custom';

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
