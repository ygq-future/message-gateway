import type { ProxyMode } from '../proxy';
import type { AiPipelineStatus } from './ai-routing';
import type { AuditListItem } from './audits';
import type { DeliveryJobStatus, PushProviderType, PushTargetType } from './deliveries';
import type { AuditStatus } from './hub-defaults';
import type { MessageOutcome, PushFormat } from './hub-types';
import type { OutboxEntry, OutboxStatus } from './mail';

export interface PushErrorDiagnostic {
  code: string;
  providerType: PushProviderType;
  retryable: boolean;
  httpStatus?: number;
  providerCode?: number;
  rawMessage: string;
  titleZh: string;
  titleEn: string;
  hintZh: string;
  hintEn: string;
  category:
    | 'auth'
    | 'permission'
    | 'target'
    | 'format'
    | 'quota'
    | 'rate_limit'
    | 'network'
    | 'conflict'
    | 'unknown';
}

export interface ProviderAccount {
  id: string;
  providerType: PushProviderType;
  name: string;
  enabled: boolean;
  config: Record<string, unknown>;
  proxyMode: ProxyMode;
  proxyUrl: string | null;
  hasSecret: true;
  bindingCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderAccountCreateInput {
  providerType: PushProviderType;
  name: string;
  enabled?: boolean;
  config: Record<string, unknown>;
  secret: Record<string, unknown>;
  proxyMode?: ProxyMode;
  proxyUrl?: string | null;
}

export interface ProviderAccountUpdateInput {
  name?: string;
  enabled?: boolean;
  config?: Record<string, unknown>;
  secret?: Record<string, unknown>;
  proxyMode?: ProxyMode;
  proxyUrl?: string | null;
}

export interface ProviderVerifyInput {
  providerAccountId?: string;
  providerType?: PushProviderType;
  config?: Record<string, unknown>;
  secret?: Record<string, unknown>;
  proxyMode?: ProxyMode;
  proxyUrl?: string | null;
}

export interface ChannelBinding {
  id: string;
  channelAliasId: string;
  channelAlias?: string;
  providerAccountId: string;
  providerAccountName: string;
  providerType: PushProviderType;
  providerAccountEnabled?: boolean;
  targetType: PushTargetType;
  targetId: string;
  targetLabel: string | null;
  chatKind?: 'auto' | 'private' | 'group';
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelAlias {
  id: string;
  alias: string;
  displayName: string;
  description: string | null;
  kind?: 'destination' | 'group' | 'legacy';
  chatKind?: 'auto' | 'private' | 'group';
  enabled: boolean;
  bindingCount: number;
  activeBindingCount: number;
  bindings: ChannelBinding[];
  createdAt: string;
  updatedAt: string;
}

export interface DeliveryJob {
  id: string;
  dispatchId: string;
  eventId: string | null;
  requestId: string | null;
  channelAliasId: string;
  channelAlias: string;
  bindingId: string;
  providerAccountId: string;
  providerType: PushProviderType;
  targetType: PushTargetType;
  targetId: string;
  title: string | null;
  content: string;
  format: PushFormat;
  urgency: string;
  metadataJson: string;
  status: DeliveryJobStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: number;
  lastError: string | null;
  lastErrorCode: string | null;
  providerMessageId: string | null;
  usedFallbackFormat: boolean;
  chunkCount: number;
  quotaWarning: boolean;
  createdAt: string;
  updatedAt: string;
  deliveredAt: string | null;
  lastAttemptStartedAt?: string | null;
  lastAttemptDurationMs?: number | null;
  queueWaitMs?: number | null;
  totalDurationMs?: number | null;
}

export type MessageDeliveryBucket = 'delivered' | 'skipped' | 'processing' | 'error';

export type MessageDeliveryResult =
  | AuditStatus
  | 'pending'
  | 'processing'
  | 'retrying'
  | 'delivered'
  | 'partial'
  | 'dead_letter'
  | 'mail_failed'
  | 'unknown';

export interface MessageDeliveryGroup {
  key: string;
  eventId: string | null;
  mail: OutboxEntry | null;
  deliveries: DeliveryJob[];
  audit: AuditListItem | null;
  receivedAt: string;
  sourceKey: string;
  sourceName?: string | null;
  jobStatus: string | null;
  result: MessageDeliveryResult;
  bucket: MessageDeliveryBucket;
  duplicates: MessageDeliveryGroup[];
}

export interface MessageDeliverySummary {
  all: number;
  delivered: number;
  skipped: number;
  processing: number;
  error: number;
}

export interface MessageDeliveryListResponse {
  ok: true;
  items: MessageDeliveryGroup[];
  total: number;
  limit: number;
  offset: number;
  summary: MessageDeliverySummary;
}

export interface MessageDeliveryListParams {
  limit?: number;
  offset?: number;
  eventId?: string;
  status?: DeliveryJobStatus;
  channelAlias?: string;
  mailStatus?: OutboxStatus;
  sourceKey?: string;
  aiStatus?: AiPipelineStatus;
  auditStatus?: AuditStatus;
  from?: number;
  to?: number;
  q?: string;
  bucket?: MessageDeliveryBucket;
  outcome?: MessageOutcome;
}

export interface GatewaySettings {
  defaultProxyUrl: string | null;
  qqDailyQuotaLimit: number;
  qqDailyQuotaWarningThreshold: number;
  httpTimeoutMs: number;
}

export interface GatewaySettingsResponse {
  ok: true;
  settings: GatewaySettings;
  runtime: {
    mode: 'production' | 'local';
    canChangePassword: boolean;
  };
}

export interface VerifyCredentialsResponse {
  ok: boolean;
  verified: boolean;
  latencyMs?: number;
  result?: {
    providerType: PushProviderType;
    identity: {
      id?: string;
      name?: string;
      username?: string;
      sandbox?: boolean;
      tokenExpiresInSec?: number;
    };
    latencyMs: number;
  };
  error?: string;
  diagnostic?: PushErrorDiagnostic;
}

export interface CapturedBindingTarget {
  targetType: PushTargetType;
  targetId: string;
  senderName: string | null;
  chatKind?: 'private' | 'group';
  rawEventType?: string;
  capturedAt: string;
}

export interface BindingSessionSnapshot {
  id: string;
  providerAccountId: string;
  providerAccountName?: string;
  providerType: PushProviderType;
  code?: string;
  command: string;
  commandText?: string;
  status: 'starting' | 'listening' | 'matched' | 'expired' | 'cancelled' | 'failed';
  ttlSeconds?: number;
  expiresAt: string;
  remainingMs: number;
  remainingSeconds: number;
  matchedTarget: CapturedBindingTarget | null;
  error?: string | null;
}
