import type {
  CanonicalEvent,
  ChannelAliasSummary,
  MailDedupMatch,
  MailDedupSettings,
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
import type { PlaceholderType } from '../../server/redaction/types';

export type { MailDedupMatch, PlaceholderType };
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
export type AiFailureFallback = 'forward_original' | 'drop';
/** How a rule treats the message: plain forward, AI organizing, or AI deciding to suppress. */
export type RoutingMode = 'direct' | 'ai_organize' | 'ai_filter';
/** Rendered push body: smart summary, summary plus original, plain original, or a template. */
export type RoutingContentPreset = 'smart' | 'summary_original' | 'original' | 'custom';
export type RoutingPushLocale = 'zh-CN' | 'en-US';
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
  settings: { auditRetentionDays: number; gatewayBaseUrl: string };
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
  hasApiKey: boolean;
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
  aiPolicy: AiPipelinePolicy;
  aiFailureFallback: AiFailureFallback;
  targetChannelAlias: string;
  messageTemplate: string;
  createdAt: string;
  updatedAt: string;
}

export interface RoutingRuleInput {
  name: string;
  enabled: boolean;
  priority: number;
  stopOnMatch: boolean;
  conditions: RoutingConditions;
  mode?: RoutingMode;
  contentPreset?: RoutingContentPreset;
  aiPolicy?: AiPipelinePolicy;
  aiFailureFallback?: AiFailureFallback;
  targetChannelAlias: string;
  messageTemplate?: string;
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
  createdAt: string;
  updatedAt: string;
}

export interface MailboxDiscovery {
  ok: true;
  paired: boolean;
  sourceKey: string;
  mailboxes: InternalMailbox[];
  fetchedAt: number | null;
  stale: boolean;
  error?: string;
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
  gatewayBaseUrl: string;
  gatewayBaseUrlConfigured: boolean;
  gatewayPaired: boolean;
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

export interface GatewayTestResult {
  ok: true;
  reachable: boolean;
  latencyMs: number;
  channels: ChannelAliasSummary[];
  fetchedAt: number | null;
  stale: boolean;
  error: string | null;
}

export class HubApiError extends Error {
  readonly status: number;
  readonly issues?: Array<{ path: string; message: string }>;

  constructor(message: string, status: number, issues?: Array<{ path: string; message: string }>) {
    super(message);
    this.name = 'HubApiError';
    this.status = status;
    this.issues = issues;
  }
}

let unauthorizedListener: (() => void) | null = null;

export function setUnauthorizedListener(fn: (() => void) | null): void {
  unauthorizedListener = fn;
}

async function requestJson<T>(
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
    throw new HubApiError(errorMessage, response.status, issues);
  }

  return parsed as T;
}

function queryString(params: Record<string, string | number | undefined>): string {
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
  getAiSettings: () => requestJson<{ ok: true; enabled: boolean }>('/api/ai/settings'),
  updateAiSettings: (enabled: boolean) =>
    requestJson<{ ok: true; enabled: boolean }>('/api/ai/settings', {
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
    requestJson<{ ok: true; providers: AiProviderAdmin[] }>('/api/ai/providers'),
  listAiModels: (input: { providerId?: string; baseUrl?: string; apiKey?: string }) =>
    requestJson<AiModelListResult>('/api/ai/models', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  createAiProvider: (payload: AiProviderInput) =>
    requestJson<{ ok: true; provider: AiProviderAdmin }>('/api/ai/providers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateAiProvider: (id: string, payload: Partial<AiProviderInput>) =>
    requestJson<{ ok: true; provider: AiProviderAdmin }>(
      `/api/ai/providers/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    ),
  deleteAiProvider: (id: string) =>
    requestJson<{ ok: true }>(`/api/ai/providers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  testAiProvider: (id: string) =>
    requestJson<AiProviderTestResult>(`/api/ai/providers/${encodeURIComponent(id)}/test`, {
      method: 'POST',
    }),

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

  // Audits
  listAudits: (params: {
    sourceKey?: string;
    status?: AuditStatus;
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
    }>(`/api/audits${queryString(params)}`),
  getAudit: (id: string) =>
    requestJson<{ ok: true; audit: AuditRecord }>(`/api/audits/${encodeURIComponent(id)}`),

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
    gatewayBaseUrl?: string;
    auditRetentionDays?: number;
    internalMailRetention?: { retainRawPayload: boolean; rawRetentionDays: number };
  }) =>
    requestJson<HubSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  testGateway: () =>
    requestJson<GatewayTestResult>('/api/settings/gateway-test', { method: 'POST' }),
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
