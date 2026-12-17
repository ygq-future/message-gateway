import type {
  CanonicalEvent,
  ChannelAliasSummary,
  GatewayDeliveryStatusItem,
  GatewayOverviewSummary,
  MailDedupMatch,
  MailDedupSettings,
  PushProviderType,
  PushTargetType,
  PushUrgency,
} from '@mg/shared/contracts';
import type { AiPolicy } from '../../ai-policy';
import type { GuardInstallation, GuardSettings, GuardStatus, GuardTestResult } from '../../guard';
import type {
  AiFailureDetail,
  AiFailureFilter,
  AiFailureKind,
  AiFailureListItem as AiFailureItem,
  AiFailureStatus,
} from '../../server/audit/ai-failures';
import type {
  MessageDeliveryOutcomeSummary,
  MessageOutcome,
} from '../../server/audit/delivery-status';
import type { PlaceholderType } from '../../server/redaction/types';

export type {
  GatewayDeliveryStatusItem,
  GatewayOverviewSummary,
  MailDedupMatch,
  MessageDeliveryOutcomeSummary,
  MessageOutcome,
  PlaceholderType,
  PushProviderType,
  PushTargetType,
};
export type SourceType = 'email' | 'sms' | 'webhook' | 'custom';
export type SourceMode = 'pipeline' | 'reply';
export type RedactionCategory = 'gitleaks' | 'cn_privacy' | 'custom';
export type RuleValidator = 'none' | 'cn_id' | 'luhn';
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
export type AuditStatus =
  'dispatched' | 'suppressed' | 'dropped' | 'dispatch_failed' | 'unrouted' | 'deduplicated';
export type AiMode = 'live' | 'mock' | 'skip';

export interface AuthStatus {
  ok: true;
  authenticated: boolean;
  needsPasswordSetup: boolean;
  mode: 'production' | 'local';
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
  mailQueue: {
    queued: number;
    processing: number;
    failed: number;
    callbacksPending: number;
  };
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

export type RedactionRestorationStatus = 'not_applied' | 'restored' | 'corrupted';

/** One encrypted, event-scoped placeholder record; the raw value is never part of the list. */
export interface RedactionMappingItem {
  id: string;
  eventId: string;
  auditId: string | null;
  sourceKey: string;
  field: string;
  placeholder: string;
  placeholderType: PlaceholderType;
  ruleId: string;
  ruleKey: string;
  spanStart: number;
  spanEnd: number;
  context: string;
  restorationStatus: RedactionRestorationStatus;
  createdAt: number;
  expiresAt: number;
}

export interface RedactionMappingQuery {
  query?: string;
  eventId?: string;
  auditId?: string;
  sourceKey?: string;
  placeholderType?: PlaceholderType;
  ruleKey?: string;
  restorationStatus?: RedactionRestorationStatus;
  from?: number;
  to?: number;
  limit?: number;
  offset?: number;
}

export interface RedactionMappingListResponse {
  ok: true;
  items: RedactionMappingItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface RedactionMappingRevealResponse {
  ok: true;
  mapping: RedactionMappingItem;
  value: string;
}

export interface RedactionMappingComparison {
  safeInput: string;
  auditPlaceholder: string | null;
  matchedBy: 'span' | 'rule' | 'placeholder' | 'field' | null;
  rawOutput: string | null;
  restoredOutput: string | null;
  outboundStatus: string | null;
}

export interface RedactionMappingAuditResponse {
  ok: true;
  auditId: string | null;
  auditStatus: AuditStatus | null;
  aiStatus: AiPipelineStatus | null;
  comparison: RedactionMappingComparison;
}

export interface RedactionMappingSettingsResponse {
  ok: true;
  retentionDays: number;
  options: readonly number[];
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
  error?: string;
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
  status?: string;
  error?: string;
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
  sourceKeys?: string[];
  mailboxIds?: string[];
  sourceTypes?: SourceType[];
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

export interface SourceRuleReference {
  id: string;
  name: string;
  enabled: boolean;
  version: number;
  mode: RoutingMode;
  targetChannelAliases: string[];
  shared: boolean;
  impactedSourceCount: number;
  hasExtraConditions: boolean;
}

export interface SourceNotificationSummary {
  sourceRef: string;
  paused: boolean;
  pausedAt: string | null;
  kind: 'none' | 'simple' | 'complex';
  mode: RoutingMode | null;
  targetChannelAliases: string[];
  ruleId: string | null;
  ruleVersion: number | null;
  rules: SourceRuleReference[];
  activeRuleCount: number;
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
  expiresAt: number;
  remainingMs?: number;
  remainingSeconds: number;
  capturedTargetType?: PushTargetType | null;
  capturedTargetId?: string | null;
  capturedTargetLabel?: string | null;
  capturedSender?: string | null;
  capturedChatKind?: 'auto' | 'private' | 'group' | null;
  error?: string | null;
}

export interface MailProviderPreset {
  id: string;
  label: string;
  host: string;
  port: number;
  secure: boolean;
  hint: string;
}

export interface ChannelSync {
  ok: true;
  channels: ChannelAliasSummary[];
  fetchedAt: number | null;
  stale: boolean;
  error?: string;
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

export type AuditRestorationStatus = 'none' | 'complete' | 'partial' | 'expired' | 'unavailable';

export interface AuditRestorationSummary {
  status: AuditRestorationStatus;
  restored: number;
  expired: number;
  unavailable: number;
}

export interface AuditListItem {
  id: string;
  eventId: string;
  sourceKey: string;
  sourceType: string | null;
  origin: 'hook' | 'internal';
  status: AuditStatus;
  aiStatus: AiPipelineStatus;
  occurredAt: string;
  receivedAt: string;
  createdAt: number;
  hasRawPayload: boolean;
  /** Placeholder-safe message subject from the redacted normalized snapshot. */
  subject: string;
  senderName: string | null;
  senderAddress: string | null;
  sourceMailbox: string | null;
  sourceFolder: string | null;
  deliveryOutcome?: MessageDeliveryOutcomeSummary;
  restoration?: AuditRestorationSummary;
}

export interface AuditSpanHit {
  field: string;
  start: number;
  end: number;
  type: PlaceholderType;
  placeholder: string;
  ruleId: string;
  ruleKey: string;
}

export interface AuditRecord extends AuditListItem {
  ingress: {
    origin: 'hook' | 'internal';
    sourceKey: string;
    sourceId?: string;
    clientIp?: string;
    contentType?: string | null;
    dedupKey?: string;
    receivedAt: string;
    bodyBytes: number;
    headers: Record<string, string>;
    rawPayload: 'retained' | 'disabled' | 'omitted';
    rawPayloadTruncated: boolean;
  };
  normalized: { event: CanonicalEvent };
  redaction: {
    totalHits: number;
    byType: Record<string, number>;
    byField: Record<string, number>;
    hits: AuditSpanHit[];
  };
  ai: {
    status: AiPipelineStatus;
    policy: AiPipelinePolicy;
    aiEnabled: boolean;
    externalRequestMade: boolean;
    latencyMs: number;
    providerId?: string;
    tokenUsage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
    output?: AiPatch;
    fallbackApplied: boolean;
    fallbackReason?: string;
    error?: string;
  };
  routing: {
    suppressed: boolean;
    suppressionReason?: string;
    matchedRules: MatchedRuleSummary[];
    routes: Array<{
      ruleId: string;
      ruleName: string;
      channelAlias: string;
      channelAliases?: string[];
      status: 'dispatched' | 'deduplicated' | 'dropped' | 'failed';
      dispatchId?: string;
      acceptedCount?: number;
      deduplicatedCount?: number;
      urgency?: AiUrgency;
      reason?: string;
    }>;
    dedup?: MailDedupMatch;
  };
  rawPayloadExpiresAt: number | null;
}

export interface MatchedRuleSummary {
  id: string;
  name: string;
  priority: number;
  stopOnMatch: boolean;
  mode?: RoutingMode;
  aiPolicy: AiPipelinePolicy;
  aiFailureFallback: AiFailureFallback;
  channelAlias: string;
  channelAliases?: string[];
  contentPreset?: RoutingContentPreset;
}

export interface AiPatch {
  shouldNotify: boolean;
  urgency: AiUrgency;
  category: string;
  /** Short structured headline; empty when the model omitted it. */
  title: string;
  summary: string;
  /** Optional structured enrichment; empty arrays when absent. */
  keyPoints: string[];
  actions: string[];
  reason: string;
  tags: string[];
}

export interface RestoredSpan {
  start: number;
  end: number;
  placeholder: string;
  type: PlaceholderType;
  restoredLength: number;
}

export interface RestoreDetailedResult {
  text: string;
  restoredCount: number;
  corrupted: string[];
  spans: RestoredSpan[];
}

export interface RedactionSpanReport {
  start: number;
  end: number;
  type: PlaceholderType;
  placeholder: string;
  ruleId: string;
  ruleKey: string;
}

export interface FieldRedactionReport {
  field: 'title' | 'content' | 'sender.name' | 'sender.address' | 'sender.platformId';
  spans: RedactionSpanReport[];
}

export interface AiSafeEventPayload {
  eventId: string;
  sourceType: SourceType;
  sourceKey: string;
  occurredAt: string;
  receivedAt: string;
  title: string;
  content: string;
  sender: { name?: string; address?: string; platformId?: string };
}

export interface PushPreview extends MatchedRuleSummary {
  wouldDispatch: boolean;
  dispatchId: string;
  content?: string;
  urgency?: AiUrgency;
  reason?: string;
  /** True when a smart/summary preset fell back to the plain original because AI was unavailable. */
  fallbackApplied?: boolean;
}

export interface DryRunResult {
  ok: true;
  sourceKey: string;
  sourceName: string;
  aiMode: AiMode;
  importedFromAuditId: string | null;
  warnings: string[];
  stages: {
    ingress: {
      origin: 'hook' | 'internal';
      sourceKey: string;
      sourceName: string;
      contentType: string | null;
      receivedAt: string;
      bodyBytes: number;
      rawPayload: 'provided' | 'missing';
      headers: Record<string, string>;
    };
    normalized: { event: CanonicalEvent };
    redaction: {
      aiSafePayload: AiSafeEventPayload;
      reports: FieldRedactionReport[];
      totalHits: number;
    };
    ai: {
      status: AiPipelineStatus;
      policy: AiPipelinePolicy;
      providerId: string | null;
      latencyMs: number;
      externalRequestMade: boolean;
      tokenUsage: {
        promptTokens?: number;
        completionTokens?: number;
        totalTokens?: number;
      } | null;
      rawOutput: AiPatch | null;
      output: AiPatch | null;
      error: string | null;
    };
    routing: {
      suppressed: boolean;
      suppressionReason: string | null;
      matchedRules: MatchedRuleSummary[];
      previews: PushPreview[];
    };
  };
  restoration: {
    summary: RestoreDetailedResult | null;
    reason: RestoreDetailedResult | null;
    tags: RestoreDetailedResult[];
  };
}

export interface DryRunInput {
  sourceKey?: string;
  auditId?: string;
  rawBody?: string;
  headers?: Record<string, string>;
  aiMode: AiMode;
  mockPatch?: Partial<AiPatch>;
  /** Unsaved drawer draft; when present it is the only rule evaluated so its push can be previewed. */
  draftRule?: RoutingRuleInput & { id?: string };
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

export class HubApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly issues?: Array<{ path: string; message: string }>;
  readonly data?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    issues?: Array<{ path: string; message: string }>,
    code?: string,
    data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HubApiError';
    this.status = status;
    this.code = code;
    this.issues = issues;
    this.data = data;
  }
}

let unauthorizedListener: (() => void) | null = null;

export function setUnauthorizedListener(fn: (() => void) | null): void {
  unauthorizedListener = fn;
}

export async function requestJson<T>(
  path: string,
  init?: RequestInit & { skipUnauthorizedEvent?: boolean },
): Promise<T> {
  const { skipUnauthorizedEvent, ...fetchInit } = init ?? {};
  const headers = new Headers(fetchInit.headers);
  if (fetchInit.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    credentials: 'same-origin',
    ...fetchInit,
    headers,
  });

  if (response.status === 401 && !skipUnauthorizedEvent) {
    unauthorizedListener?.();
  }

  let parsed: unknown = null;
  const rawText = await response.text();
  if (rawText.trim().length > 0) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const errorMessage =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof parsed.error === 'string' &&
      parsed.error.trim().length > 0
        ? parsed.error
        : `HTTP ${response.status}`;
    const issues =
      parsed && typeof parsed === 'object' && 'issues' in parsed && Array.isArray(parsed.issues)
        ? (parsed.issues as Array<{ path: string; message: string }>)
        : undefined;
    const data =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : undefined;
    const code = data && typeof data.code === 'string' ? data.code : undefined;
    throw new HubApiError(errorMessage, response.status, issues, code, data);
  }

  return parsed as T;
}

export function queryString(params: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  const serialized = query.toString();
  return serialized ? `?${serialized}` : '';
}

export const hubApi = {
  // Authentication
  getAuthStatus: () => requestJson<AuthStatus>('/api/auth/status', { skipUnauthorizedEvent: true }),
  setupPassword: (password: string) =>
    requestJson<{ ok: true }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ password }),
      skipUnauthorizedEvent: true,
    }),
  login: (password: string) =>
    requestJson<{ ok: true }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
      skipUnauthorizedEvent: true,
    }),
  logout: () => requestJson<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
  changePassword: (currentPassword: string, newPassword: string) =>
    requestJson<{ ok: true }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  // Overview
  getOverview: (hours?: number) =>
    requestJson<OverviewResponse>(`/api/overview${queryString({ hours })}`),

  // Sources
  listSources: () => requestJson<{ ok: true; sources: AdminSource[] }>('/api/sources'),
  createSource: (payload: SourceInput) =>
    requestJson<{ ok: true; source: AdminSource }>('/api/sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateSource: (id: string, payload: Omit<Partial<SourceInput>, 'key'>) =>
    requestJson<{ ok: true; source: AdminSource }>(`/api/sources/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteSource: (id: string) =>
    requestJson<{ ok: true }>(`/api/sources/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  generateSecret: () =>
    requestJson<{ ok: true; secret: string }>('/api/sources/generate-secret', { method: 'POST' }),

  // Redaction
  listRedactionRules: () =>
    requestJson<{ ok: true; rules: RedactionRule[] }>('/api/redaction/rules'),
  createRedactionRule: (payload: RedactionRuleInput) =>
    requestJson<{ ok: true; rule: RedactionRule }>('/api/redaction/rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateRedactionRule: (id: string, payload: Partial<RedactionRuleInput>) =>
    requestJson<{ ok: true; rule: RedactionRule }>(
      `/api/redaction/rules/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    ),
  deleteRedactionRule: (id: string) =>
    requestJson<{ ok: true }>(`/api/redaction/rules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  testRedaction: (text: string, ruleIds?: string[]) =>
    requestJson<RedactionTestResult>('/api/redaction/test', {
      method: 'POST',
      body: JSON.stringify({ text, ...(ruleIds ? { ruleIds } : {}) }),
    }),

  // Redaction history (encrypted, event-scoped mappings)
  listRedactionMappings: (params: RedactionMappingQuery) =>
    requestJson<RedactionMappingListResponse>(
      `/api/redaction/mappings${queryString({ ...params })}`,
    ),
  getRedactionMappingAudit: (id: string) =>
    requestJson<RedactionMappingAuditResponse>(
      `/api/redaction/mappings/${encodeURIComponent(id)}/audit`,
    ),
  deleteRedactionMapping: (id: string) =>
    requestJson<{ ok: true; deleted: number }>(
      `/api/redaction/mappings/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  deleteRedactionMappings: (payload: {
    ids?: string[];
    filter?: Omit<RedactionMappingQuery, 'limit' | 'offset'>;
  }) =>
    requestJson<{ ok: true; deleted: number }>('/api/redaction/mappings/delete', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  revealRedactionMapping: (id: string) =>
    requestJson<RedactionMappingRevealResponse>(
      `/api/redaction/mappings/${encodeURIComponent(id)}/reveal`,
    ),
  getRedactionMappingSettings: () =>
    requestJson<RedactionMappingSettingsResponse>('/api/redaction/mappings/settings'),
  updateRedactionMappingSettings: (retentionDays: number) =>
    requestJson<RedactionMappingSettingsResponse>('/api/redaction/mappings/settings', {
      method: 'PUT',
      body: JSON.stringify({ retentionDays }),
    }),
  clearRedactionMappings: () =>
    requestJson<{ ok: true; deleted: number }>('/api/redaction/mappings', { method: 'DELETE' }),

  // AI
  getAiReadiness: () => requestJson<{ ok: true; readiness: AiReadinessState }>('/api/ai/readiness'),
  getAiSettings: () =>
    requestJson<{ ok: true; enabled: boolean; readiness?: AiReadinessState }>('/api/ai/settings'),
  updateAiSettings: (enabled: boolean) =>
    requestJson<{ ok: true; enabled: boolean; readiness?: AiReadinessState }>('/api/ai/settings', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),
  getAiPolicy: () => requestJson<AiPolicyResponse>('/api/ai/policy'),
  updateAiPolicy: (policy: Partial<AiPolicy>) =>
    requestJson<AiPolicyResponse>('/api/ai/policy', {
      method: 'PUT',
      body: JSON.stringify(policy),
    }),
  listAiProviders: () =>
    requestJson<{ ok: true; providers: AiProviderAdmin[]; readiness?: AiReadinessState }>(
      '/api/ai/providers',
    ),
  listAiModels: (input: {
    providerId?: string;
    baseUrl?: string;
    apiKey?: string;
    proxyMode?: 'inherit' | 'direct' | 'custom';
    proxyUrl?: string | null;
  }) =>
    requestJson<AiModelListResult>('/api/ai/models', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  createAiProvider: (payload: AiProviderInput) =>
    requestJson<{ ok: true; provider: AiProviderAdmin; readiness?: AiReadinessState }>(
      '/api/ai/providers',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  updateAiProvider: (id: string, payload: Partial<AiProviderInput>) =>
    requestJson<{ ok: true; provider: AiProviderAdmin; readiness?: AiReadinessState }>(
      `/api/ai/providers/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    ),
  deleteAiProvider: (id: string) =>
    requestJson<{ ok: true; readiness?: AiReadinessState }>(
      `/api/ai/providers/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
      },
    ),
  testAiProvider: (id: string) =>
    requestJson<
      AiProviderTestResult & { provider?: AiProviderAdmin; readiness?: AiReadinessState }
    >(`/api/ai/providers/${encodeURIComponent(id)}/test`, {
      method: 'POST',
    }),
  testAllAiProviders: () =>
    requestJson<{
      ok: true;
      results: Array<AiProviderTestResult & { providerId: string }>;
      providers: AiProviderAdmin[];
      readiness: AiReadinessState;
    }>('/api/ai/providers/test-all', { method: 'POST' }),

  // AI failure history (failed exchanges only; successes are never stored)
  listAiFailures: (params: AiFailureQuery) =>
    requestJson<AiFailureListResponse>(`/api/ai/failures${queryString({ ...params })}`),
  getAiFailure: (id: string) =>
    requestJson<AiFailureDetailResponse>(`/api/ai/failures/${encodeURIComponent(id)}`),
  deleteAiFailure: (id: string) =>
    requestJson<{ ok: true; deleted: number }>(`/api/ai/failures/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  clearAiFailures: () =>
    requestJson<{ ok: true; deleted: number }>('/api/ai/failures', { method: 'DELETE' }),
  getAiFailureSettings: () => requestJson<AiFailureSettingsResponse>('/api/ai/failures/settings'),
  updateAiFailureSettings: (retentionDays: number) =>
    requestJson<AiFailureSettingsResponse>('/api/ai/failures/settings', {
      method: 'PUT',
      body: JSON.stringify({ retentionDays }),
    }),

  // Routing
  listRoutingRules: () => requestJson<{ ok: true; rules: RoutingRule[] }>('/api/routing/rules'),
  createRoutingRule: (payload: RoutingRuleInput) =>
    requestJson<{ ok: true; rule: RoutingRule }>('/api/routing/rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateRoutingRule: (id: string, payload: Partial<RoutingRuleInput>) =>
    requestJson<{ ok: true; rule: RoutingRule }>(`/api/routing/rules/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteRoutingRule: (id: string) =>
    requestJson<{ ok: true }>(`/api/routing/rules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  reorderRoutingRules: (ids: string[]) =>
    requestJson<{ ok: true; rules: RoutingRule[] }>('/api/routing/rules/order', {
      method: 'PUT',
      body: JSON.stringify({ ids }),
    }),
  upgradeDefaultRoutingTemplates: () =>
    requestJson<{ ok: true; rules: RoutingRule[]; upgraded: number }>(
      '/api/routing/rules/upgrade-defaults',
      { method: 'POST' },
    ),
  getRoutingPushLocale: () =>
    requestJson<{ ok: true; pushLocale: RoutingPushLocale }>('/api/routing/push-locale'),
  updateRoutingPushLocale: (pushLocale: RoutingPushLocale) =>
    requestJson<{ ok: true; pushLocale: RoutingPushLocale }>('/api/routing/push-locale', {
      method: 'PUT',
      body: JSON.stringify({ pushLocale }),
    }),
  listGatewayChannels: (refresh?: boolean) =>
    requestJson<ChannelSync>(
      `/api/gateway/channels${queryString({ refresh: refresh ? 1 : undefined })}`,
    ),
  listMailboxes: (refresh?: boolean) =>
    requestJson<MailboxDiscovery>(
      `/api/discovery/mailboxes${queryString({ refresh: refresh ? 1 : undefined })}`,
    ),

  // Destinations & Gateway proxy
  listDestinations: () =>
    requestJson<{
      ok: boolean;
      destinations: ChannelAliasSummary[];
      stale: boolean;
      offline?: boolean;
      error?: string;
    }>('/api/destinations'),
  createDestination: (payload: {
    providerAccountId: string;
    targetType: PushTargetType;
    targetId: string;
    targetLabel?: string | null;
    chatKind?: 'auto' | 'private' | 'group';
    displayName?: string;
    enabled?: boolean;
    reuseExisting?: boolean;
  }) =>
    requestJson<{ ok: true; destination: ChannelAliasSummary }>('/api/destinations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateDestination: (
    id: string,
    payload: { displayName?: string; targetLabel?: string | null; enabled?: boolean },
  ) =>
    requestJson<{ ok: true; destination: ChannelAliasSummary }>(
      `/api/destinations/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    ),
  deleteDestination: (id: string) =>
    requestJson<{ ok: true }>(`/api/destinations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testDestination: (
    id: string,
    payload?: {
      bindingId?: string;
      title?: string;
      content?: string;
      format?: 'markdown' | 'text';
    },
  ) =>
    requestJson<{
      ok: boolean;
      delivered?: boolean;
      latencyMs?: number;
      error?: string;
    }>(`/api/destinations/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),
  createDestinationGroup: (payload: {
    displayName: string;
    description?: string | null;
    enabled?: boolean;
    memberAliases: string[];
  }) =>
    requestJson<{ ok: true; group: ChannelAliasSummary }>('/api/destination-groups', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateDestinationGroup: (
    id: string,
    payload: {
      displayName?: string;
      description?: string | null;
      enabled?: boolean;
      memberAliases?: string[];
    },
  ) =>
    requestJson<{ ok: true; group: ChannelAliasSummary }>(
      `/api/destination-groups/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    ),
  listGatewayProviders: (providerType?: PushProviderType) =>
    requestJson<{ ok: true; accounts: GatewayProviderAccount[] }>(
      `/api/gateway/providers${queryString({ providerType })}`,
    ),
  createGatewayProvider: (payload: Record<string, unknown>) =>
    requestJson<{ ok: true; account: GatewayProviderAccount }>('/api/gateway/providers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  verifyGatewayProvider: (payload: Record<string, unknown>) =>
    requestJson<{
      ok: boolean;
      verified?: boolean;
      latencyMs?: number;
      result?: {
        providerType: PushProviderType;
        identity: { id?: string; name?: string; username?: string };
        latencyMs: number;
      };
      error?: string;
    }>('/api/gateway/providers/verify', { method: 'POST', body: JSON.stringify(payload) }),
  createBindingSession: (providerAccountId: string) =>
    requestJson<{ ok: true; session: BindingSessionSnapshot }>('/api/gateway/binding-sessions', {
      method: 'POST',
      body: JSON.stringify({ providerAccountId }),
    }),
  getBindingSession: (id: string) =>
    requestJson<{ ok: true; session: BindingSessionSnapshot }>(
      `/api/gateway/binding-sessions/${encodeURIComponent(id)}`,
    ),
  cancelBindingSession: (id: string) =>
    requestJson<{ ok: true }>(`/api/gateway/binding-sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  switchBindingProvider: (
    bindingId: string,
    payload: {
      newProviderAccountId: string;
      targetType?: PushTargetType;
      targetId?: string;
      targetLabel?: string | null;
      dryRun?: boolean;
      sendTestMessage?: boolean;
    },
  ) =>
    requestJson<{ ok: boolean; error?: string }>(
      `/api/gateway/bindings/${encodeURIComponent(bindingId)}/switch-provider`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  getGatewayOverview: () => requestJson<GatewayOverviewSummary>('/api/gateway/overview'),

  // Source Notifications & Mailbox proxy
  listSourceNotifications: () =>
    requestJson<{ ok: true; notifications: Record<string, SourceNotificationSummary> }>(
      '/api/sources/notifications',
    ),
  setSourceNotificationPaused: (sourceRef: string, paused: boolean) =>
    requestJson<{ ok: true; state: { sourceRef: string; paused: boolean } }>(
      '/api/sources/notifications/pause',
      { method: 'PUT', body: JSON.stringify({ sourceRef, paused }) },
    ),
  upsertQuickSourceNotification: (payload: {
    resume?: boolean;
    sourceRef: string;
    sourceLabel?: string;
    mode: RoutingMode;
    targetChannelAliases: string[];
    ruleId?: string;
    expectedVersion?: number;
  }) =>
    requestJson<{ ok: true; rule: RoutingRule }>('/api/sources/notifications/quick', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  getMailboxPresets: () =>
    requestJson<{ ok: true; presets: MailProviderPreset[] }>('/api/mailboxes/presets'),
  probeMailbox: (payload: {
    providerPreset: string;
    imapHost: string;
    imapPort: number;
    imapSecure: boolean;
    username: string;
    password: string;
    proxyMode?: string;
    proxyUrl?: string | null;
  }) =>
    requestJson<{ ok: boolean; folders?: string[]; error?: string }>('/api/mailboxes/probe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  createMailbox: (payload: Record<string, unknown>) =>
    requestJson<{ ok: true; account: InternalMailbox }>('/api/mailboxes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateMailbox: (id: string, payload: Record<string, unknown>) =>
    requestJson<{ ok: true; account: InternalMailbox }>(
      `/api/mailboxes/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    ),
  deleteMailbox: (id: string) =>
    requestJson<{ ok: true }>(`/api/mailboxes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  probeSavedMailbox: (id: string, payload?: Record<string, unknown>) =>
    requestJson<{ ok: boolean; folders?: string[]; error?: string }>(
      `/api/mailboxes/${encodeURIComponent(id)}/probe`,
      { method: 'POST', body: JSON.stringify(payload ?? {}) },
    ),
  pollMailbox: (id: string) =>
    requestJson<{ ok: boolean; accepted?: number; error?: string }>(
      `/api/mailboxes/${encodeURIComponent(id)}/poll`,
      { method: 'POST' },
    ),

  // Audits
  listAudits: (params: {
    sourceKey?: string;
    status?: AuditStatus;
    outcome?: MessageOutcome;
    aiStatus?: AiPipelineStatus;
    eventId?: string;
    from?: number;
    to?: number;
    limit?: number;
    offset?: number;
  }) =>
    requestJson<{
      ok: true;
      items: AuditListItem[];
      total: number;
      limit: number;
      offset: number;
      gatewayState?: { online: boolean; error?: string };
    }>(`/api/audits${queryString(params)}`),
  getAudit: (id: string) =>
    requestJson<{
      ok: true;
      audit: AuditRecord;
      deliveryOutcome?: MessageDeliveryOutcomeSummary;
      deliveries?: GatewayDeliveryStatusItem[];
      gatewayState?: { online: boolean; error?: string };
      mailCallback?: {
        mailJobStatus: string;
        callbackStatus: string;
        callbackAttempts: number;
        callbackError: string | null;
        mailCollectorOnline: boolean;
        outboxStatus: string | null;
        outboxError: string | null;
      };
    }>(`/api/audits/${encodeURIComponent(id)}`),
  retryAuditDelivery: (auditId: string, deliveryId: string) =>
    requestJson<{ ok: boolean; delivery?: GatewayDeliveryStatusItem; error?: string }>(
      `/api/audits/${encodeURIComponent(auditId)}/deliveries/${encodeURIComponent(deliveryId)}/retry`,
      { method: 'POST' },
    ),

  // Dry-run
  runDryRun: (payload: DryRunInput) =>
    requestJson<DryRunResult>('/api/dry-run', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Settings
  getSettings: () => requestJson<HubSettings>('/api/settings'),
  updateSettings: (payload: {
    defaultProxyUrl?: string | null;
    auditRetentionDays?: number;
    internalMailRetention?: { retainRawPayload: boolean; rawRetentionDays: number };
  }) =>
    requestJson<HubSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  getMailDedupSettings: () => requestJson<MailDedupSettingsResponse>('/api/settings/mail-dedup'),
  updateMailDedupSettings: (settings: MailDedupSettings) =>
    requestJson<MailDedupSettingsResponse>('/api/settings/mail-dedup', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),
  clearMailDedupRecords: () =>
    requestJson<MailDedupSettingsResponse>('/api/settings/mail-dedup/records', {
      method: 'DELETE',
    }),

  // Ingress network
  getNetwork: () => requestJson<{ ok: true; network: HubNetworkState }>('/api/network'),
  updateNetwork: (payload: NetworkUpdateInput) =>
    requestJson<{ ok: true; network: HubNetworkState }>('/api/network', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  // AstrLink Guard
  getGuard: () => requestJson<GuardStatus>('/api/guard'),
  updateGuard: (settings: GuardSettings) =>
    requestJson<GuardStatus>('/api/guard', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),
  installGuard: () => requestJson<GuardStatus>('/api/guard/install', { method: 'POST' }),
  downloadGuard: () => requestJson<GuardStatus>('/api/guard/download', { method: 'POST' }),
  retryGuard: () => requestJson<GuardStatus>('/api/guard/retry', { method: 'POST' }),
  getGuardInstallation: () => requestJson<GuardInstallation>('/api/guard/installation'),
  testGuard: (text: string) =>
    requestJson<GuardTestResult>('/api/guard/test', {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  deleteGuard: () => requestJson<GuardStatus>('/api/guard', { method: 'DELETE' }),
};

export function formatTimestamp(iso: string | null | undefined, locale: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}
