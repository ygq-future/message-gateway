import type { PushProviderType, PushTargetType, PushUrgency } from '@mg/shared/contracts';
import type { AiPolicy } from '@mg/shared/contracts';
import type { AuditStatus } from '@mg/shared/contracts';
import type {
  AiFailureDetail,
  AiFailureFilter,
  AiFailureKind,
  AiFailureListItem as AiFailureItem,
  AiFailureStatus,
} from '@mg/shared/contracts';
import type { SourceAdapterType, SourceType } from './types-sources';

export type AiPipelineStatus =
  | 'ok'
  | 'skipped'
  | 'no_provider'
  | 'timeout'
  | 'http_error'
  | 'request_error'
  | 'parse_error'
  | 'redaction_error'
  | 'provider_error'
  | 'corrupted_placeholder';
export type AiPipelinePolicy = 'inherit' | 'force_on' | 'skip_fast_path';
export type AiUrgency = PushUrgency;
export type AiFailureFallback = 'pause' | 'forward_original' | 'drop';
export type AiProviderTestState = 'passed' | 'untested' | 'failed' | 'stale';
export type AiReadinessReason =
  | 'ready'
  | 'master_off'
  | 'no_providers'
  | 'no_enabled_providers'
  | 'untested_providers'
  | 'all_tests_failed';

export interface AiReadinessState {
  ready: boolean;
  canEnableMaster: boolean;
  masterEnabled: boolean;
  reason: AiReadinessReason;
  totalProviderCount: number;
  enabledProviderCount: number;
  qualifiedProviderCount: number;
  qualifiedProviderIds: string[];
  untestedEnabledCount: number;
  staleEnabledCount: number;
  failedEnabledCount: number;
  affectedRuleCount: number;
  affectedRules: Array<{
    id: string;
    name: string;
    enabled: boolean;
    mode: RoutingMode;
  }>;
}
/** How a rule treats the message: plain forward, AI organizing, or AI deciding to suppress. */
export type RoutingMode = 'direct' | 'ai_organize' | 'ai_filter';
/** Rendered push body: smart summary, summary plus original, plain original, or a template. */
export type RoutingContentPreset = 'smart' | 'summary_original' | 'original' | 'custom';
export type RoutingPushLocale = 'zh-CN' | 'en-US';
/** Per-rule push-body language; `inherit` follows the global persisted language. */
export type RoutingRulePushLocale = 'inherit' | RoutingPushLocale;
export type { AuditStatus };
export type AiMode = 'live' | 'mock' | 'skip';

export interface AiProviderStats {
  analysisCount: number;
  successCount: number;
  failureCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  updatedAt: string | null;
}

export interface AiProviderAdmin {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  /** Preset value or operator-authored custom language guidance. */
  responseLanguage: string;
  timeoutMs: number;
  priority: number;
  enabled: boolean;
  proxyMode: 'inherit' | 'direct' | 'custom';
  proxyUrl: string | null;
  hasApiKey: boolean;
  configVersion: number;
  testState: AiProviderTestState;
  qualified: boolean;
  lastTestStatus: string | null;
  lastTestAt: string | null;
  lastTestError: string | null;
  lastTestConfigVersion: number | null;
  lastTestLatencyMs: number | null;
  createdAt: string;
  updatedAt: string;
  /** Lifetime counters recorded by the hub, independent of audit retention. */
  stats: AiProviderStats;
}

export interface AiProviderInput {
  name: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  responseLanguage?: string;
  timeoutMs?: number;
  priority: number;
  enabled: boolean;
  proxyMode?: 'inherit' | 'direct' | 'custom';
  proxyUrl?: string | null;
}

export type AiProbeStatus = 'ok' | 'timeout' | 'http_error' | 'parse_error' | 'request_error';

export interface AiProviderTestResult {
  ok: boolean;
  status: AiProbeStatus;
  latencyMs: number;
  code?: string;
  error?: string;
  proxyError?: string;
}

export type { AiFailureDetail, AiFailureItem, AiFailureKind, AiFailureStatus };
export type AiFailureQuery = Partial<AiFailureFilter>;

export interface AiFailureListResponse {
  ok: true;
  items: AiFailureItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface AiFailureDetailResponse {
  ok: true;
  failure: AiFailureDetail;
}

export interface AiFailureSettingsResponse {
  ok: true;
  retentionDays: number;
  options: readonly number[];
}

export interface AiModelListResult {
  ok: boolean;
  models: string[];
  latencyMs?: number;
  code?: string;
  status?: string;
  error?: string;
  proxyError?: string;
}

export type { AiPolicy };

export interface AiPolicyResponse {
  ok: true;
  policy: AiPolicy;
  defaults: AiPolicy;
}

export interface TextCondition {
  mode: 'contains' | 'equals' | 'regex';
  value: string;
  caseSensitive: boolean;
}

export interface RoutingConditions {
  sourceMatch?: 'any';
  sourceKeys?: string[];
  mailboxIds?: string[];
  sourceTypes?: SourceType[];
  adapterTypes?: SourceAdapterType[];
  sender?: TextCondition;
  title?: TextCondition;
  content?: TextCondition;
  aiCategories?: string[];
  aiExcludedCategories?: string[];
  aiUrgencies?: AiUrgency[];
  aiShouldNotify?: boolean;
}

export interface RoutingRule {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  stopOnMatch: boolean;
  conditions: RoutingConditions;
  mode: RoutingMode;
  contentPreset: RoutingContentPreset;
  pushLocale: RoutingRulePushLocale;
  aiPolicy: AiPipelinePolicy;
  aiFailureFallback: AiFailureFallback;
  aiFailureFallbackExplicit: boolean;
  targetChannelAlias: string;
  targetChannelAliases: string[];
  messageTemplate: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface RoutingRuleInput {
  name?: string;
  enabled: boolean;
  priority: number;
  stopOnMatch: boolean;
  conditions: RoutingConditions;
  mode?: RoutingMode;
  contentPreset?: RoutingContentPreset;
  pushLocale?: RoutingRulePushLocale;
  aiPolicy?: AiPipelinePolicy;
  aiFailureFallback?: AiFailureFallback;
  targetChannelAlias?: string;
  targetChannelAliases?: string[];
  messageTemplate?: string;
  expectedVersion?: number;
}

export interface PausedSourceNotification {
  sourceRef: string;
  paused: boolean;
  pausedAt: string | null;
  updatedAt: string;
}

export interface GatewayProviderAccount {
  id: string;
  name: string;
  providerType: PushProviderType;
  enabled: boolean;
  appId?: string | null;
  sandbox?: boolean;
  apiBaseUrl?: string | null;
  proxyMode?: string;
  proxyUrl?: string | null;
  bindingCount?: number;
  createdAt: string;
  updatedAt: string;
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

export interface InternalMailbox {
  id: string;
  name: string;
  emailAddress: string;
  providerPreset: string;
  enabled: boolean;
  folders: string[];
  pollIntervalSeconds: number;
  lastPolledAt: string | null;
  lastPollStatus: string | null;
  lastError: string | null;
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  username?: string;
  proxyMode?: string;
  proxyUrl?: string | null;
  firstSyncPolicy?: 'future_only' | 'latest_n';
  createdAt: string;
  updatedAt: string;
}

export interface MailboxDiscovery {
  ok: true;
  sourceKey: string;
  mailboxes: InternalMailbox[];
  fetchedAt: number | null;
  stale: boolean;
  error?: string;
}
