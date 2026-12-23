import type { ProxyMode } from '../proxy';
import type { AiPolicy } from './ai-policy';
import type { PushLocale, RoutingRulePushLocale, SourceAdapterType } from './hub-defaults';
import type { AiFailureDetail, AiFailureFilter, AiFailureListItem } from './hub-types';
import type { PushUrgency, SourceType } from './index';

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

/** How a rule treats the message: plain forward, AI organizing, or AI deciding to suppress. */
export type RoutingMode = 'direct' | 'ai_organize' | 'ai_filter';
/** Rendered push body: smart summary, summary plus original, plain original, or a template. */
export type RoutingContentPreset = 'smart' | 'summary_original' | 'original' | 'custom';
export type RoutingPushLocale = PushLocale;
export type AiMode = 'live' | 'mock' | 'skip';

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
  proxyMode: ProxyMode;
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
  proxyMode?: ProxyMode;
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

export type AiFailureQuery = Partial<AiFailureFilter>;

export interface AiFailureListResponse {
  ok: true;
  items: AiFailureListItem[];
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
