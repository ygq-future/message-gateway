import { z } from 'zod';
import type { ProxyMode } from '../proxy';
import type { AiPolicy } from './ai-policy';
import { SOURCE_ADAPTER_TYPES, type PushLocale, type RoutingRulePushLocale } from './hub-defaults';
import {
  AI_FAILURE_STATUSES,
  pushUrgencySchema,
  sourceTypeSchema,
  type AiFailureDetail,
  type AiFailureFilter,
  type AiFailureListItem,
  type PushUrgency,
} from './hub-types';

export const AI_PIPELINE_STATUSES = [
  'ok',
  'skipped',
  'no_provider',
  ...AI_FAILURE_STATUSES,
  'redaction_error',
  'provider_error',
] as const;
export type AiPipelineStatus = (typeof AI_PIPELINE_STATUSES)[number];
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
export const ROUTING_MODES = ['direct', 'ai_organize', 'ai_filter'] as const;
export type RoutingMode = (typeof ROUTING_MODES)[number];
/** Rendered push body: smart summary, summary plus original, plain original, or a template. */
export const ROUTING_CONTENT_PRESETS = ['smart', 'summary_original', 'original', 'custom'] as const;
export type RoutingContentPreset = (typeof ROUTING_CONTENT_PRESETS)[number];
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

export const ROUTING_TEXT_MATCH_MODES = ['contains', 'equals', 'regex'] as const;
export type RoutingTextMatchMode = (typeof ROUTING_TEXT_MATCH_MODES)[number];

export const routingTextConditionSchema = z.object({
  mode: z.enum(ROUTING_TEXT_MATCH_MODES).default('contains'),
  value: z.string().trim().min(1).max(2000),
  caseSensitive: z.boolean().default(false),
});
export type TextCondition = z.infer<typeof routingTextConditionSchema>;

export const routingConditionsSchema = z.object({
  /** Mixed selections opt into union matching. Existing stored filters remain conjunctive. */
  sourceMatch: z.literal('any').optional(),
  /** External webhook source keys. Internal mail routing should use `mailboxIds`. */
  sourceKeys: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  /** Internal Mail Collector mailbox ids (`event.metadata.accountId`). */
  mailboxIds: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  sourceTypes: z.array(sourceTypeSchema).max(4).optional(),
  /** Optional webhook format sub-filter derived from the source adapter type. */
  adapterTypes: z.array(z.enum(SOURCE_ADAPTER_TYPES)).max(SOURCE_ADAPTER_TYPES.length).optional(),
  sender: routingTextConditionSchema.optional(),
  title: routingTextConditionSchema.optional(),
  content: routingTextConditionSchema.optional(),
  aiCategories: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  aiExcludedCategories: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  aiUrgencies: z.array(pushUrgencySchema).max(4).optional(),
  aiShouldNotify: z.boolean().optional(),
});
export type RoutingConditions = z.infer<typeof routingConditionsSchema>;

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
