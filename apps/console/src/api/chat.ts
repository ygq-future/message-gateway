import { normalizeHttpProxyUrl, proxyModeOf, redactProxyCredentials } from '@mg/shared/proxy';
import type { PushFormat, PushProviderType } from '@mg/shared/contracts';
import {
  formatTimestamp as formatShortTimestamp,
  queryString,
  requestJson as hubRequestJson,
  type AiPipelineStatus,
  type AuditListItem,
  type AuditStatus,
  type MessageOutcome,
  type OutboxEntry,
  type OutboxStatus,
} from './';

export type ProviderProxyMode = 'inherit' | 'direct' | 'custom';
export type ProviderTargetType = 'c2c' | 'group' | 'chat';
export type DeliveryJobStatus = 'pending' | 'processing' | 'delivered' | 'retrying' | 'dead_letter';
export const DELIVERY_STATUS_ORDER: ReadonlyArray<DeliveryJobStatus> = [
  'pending',
  'processing',
  'retrying',
  'delivered',
  'dead_letter',
];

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
  proxyMode: ProviderProxyMode;
  proxyUrl: string | null;
  hasSecret: true;
  bindingCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelBinding {
  id: string;
  channelAliasId: string;
  channelAlias?: string;
  providerAccountId: string;
  providerAccountName: string;
  providerType: PushProviderType;
  providerAccountEnabled?: boolean;
  targetType: ProviderTargetType;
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
  targetType: ProviderTargetType;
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

export interface SettingsResponse {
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

export interface TestPushResponse {
  ok: boolean;
  delivered: boolean;
  latencyMs: number;
  result?: {
    providerMessageId?: string;
    usedFallbackFormat: boolean;
    chunkCount: number;
    quota?: {
      quotaDate: string;
      sentCount: number;
      dailyLimit: number;
      warningThreshold: number;
      warningTriggered: boolean;
    };
  };
  error?: string;
  diagnostic?: PushErrorDiagnostic;
}

function requestJson<T>(
  path: string,
  init?: RequestInit & { skipUnauthorizedEvent?: boolean },
): Promise<T> {
  return hubRequestJson<T>(path.replace(/^\/api/, '/api/chat'), init);
}

export const gatewayApi = {
  // Providers
  listProviders: () => requestJson<{ ok: true; accounts: ProviderAccount[] }>('/api/providers'),
  createProvider: (payload: {
    providerType: PushProviderType;
    name: string;
    enabled?: boolean;
    config: Record<string, unknown>;
    secret: Record<string, unknown>;
    proxyMode?: ProviderProxyMode;
    proxyUrl?: string | null;
  }) =>
    requestJson<{ ok: true; account: ProviderAccount }>('/api/providers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateProvider: (
    id: string,
    payload: {
      name?: string;
      enabled?: boolean;
      config?: Record<string, unknown>;
      secret?: Record<string, unknown>;
      proxyMode?: ProviderProxyMode;
      proxyUrl?: string | null;
    },
  ) =>
    requestJson<{ ok: true; account: ProviderAccount }>(
      `/api/providers/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),
  deleteProvider: (id: string) =>
    requestJson<{ ok: true; deletedId: string }>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  verifySavedProvider: (
    id: string,
    overrides?: {
      config?: Record<string, unknown>;
      secret?: Record<string, unknown>;
      proxyMode?: ProviderProxyMode;
      proxyUrl?: string | null;
    },
  ) =>
    requestJson<VerifyCredentialsResponse>(`/api/providers/${encodeURIComponent(id)}/verify`, {
      method: 'POST',
      body: JSON.stringify(overrides ?? {}),
    }),
  testPush: (
    id: string,
    payload: {
      targetType: ProviderTargetType;
      targetId: string;
      title?: string;
      content?: string;
      format?: PushFormat;
    },
  ) =>
    requestJson<TestPushResponse>(`/api/providers/${encodeURIComponent(id)}/test-push`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Channels
  listChannels: () => requestJson<{ ok: true; channels: ChannelAlias[] }>('/api/channels'),

  // Unified message deliveries (audit history + mail outbox + target deliveries)
  listMessageDeliveries: (params?: MessageDeliveryListParams) =>
    hubRequestJson<MessageDeliveryListResponse>(
      `/api/message-deliveries${queryString({
        limit: params?.limit,
        offset: params?.offset,
        status: params?.status,
        channelAlias: params?.channelAlias?.trim(),
        mailStatus: params?.mailStatus,
        sourceKey: params?.sourceKey?.trim(),
        aiStatus: params?.aiStatus,
        auditStatus: params?.auditStatus,
        from: params?.from,
        to: params?.to,
        q: params?.q?.trim(),
        bucket: params?.bucket,
        outcome: params?.outcome,
      })}`,
    ),
  redriveDelivery: (id: string) =>
    requestJson<{ ok: true; delivery: DeliveryJob }>(
      `/api/deliveries/${encodeURIComponent(id)}/redrive`,
      { method: 'POST' },
    ),
  redriveDeliveriesBatch: (payload: {
    ids?: string[];
    status?: 'dead_letter' | 'retrying';
    channelAlias?: string;
  }) =>
    requestJson<{ ok: true; redrivenCount: number; ids: string[] }>('/api/deliveries/redrive', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Settings & Internal Token
  getSettings: () => requestJson<SettingsResponse>('/api/settings'),
  updateSettings: (patch: Partial<GatewaySettings>) =>
    requestJson<{ ok: true; settings: GatewaySettings }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
};

type ChannelIdentity = Pick<ChannelAlias, 'id' | 'alias' | 'displayName'>;

export function deliveryChannelNames(channels: readonly ChannelIdentity[]) {
  const byId = new Map<string, string>();
  const byAlias = new Map<string, string>();
  for (const channel of channels) {
    const name = channel.displayName.trim();
    if (name) {
      byId.set(channel.id, name);
      byAlias.set(channel.alias, name);
    }
  }
  return ({ channelAliasId, channelAlias }: Pick<DeliveryJob, 'channelAliasId' | 'channelAlias'>) =>
    // A deleted destination's alias may have been reassigned.
    (channelAliasId ? byId.get(channelAliasId) : byAlias.get(channelAlias)) ?? channelAlias;
}

export function formatDeliveryChannelOption({ alias, displayName }: ChannelIdentity) {
  const name = displayName.trim();
  return name && name !== alias ? `${name} (${alias})` : alias;
}

export function deliveryStatusTone(
  status: DeliveryJobStatus,
): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  switch (status) {
    case 'delivered':
      return 'success';
    case 'retrying':
      return 'warning';
    case 'dead_letter':
      return 'danger';
    case 'processing':
      return 'info';
    default:
      return 'neutral';
  }
}

export function isRedrivableDelivery(status: DeliveryJobStatus): boolean {
  return status === 'dead_letter' || status === 'retrying';
}

export { formatShortTimestamp };

/** Same HTTP/HTTPS contract the server enforces for global and per-account proxy URLs. */
export function isValidProviderProxyUrl(raw: string): boolean {
  return normalizeHttpProxyUrl(raw) !== null;
}

export { redactProxyCredentials as redactProxyUrlCredentials, proxyModeOf as providerProxyModeOf };

/**
 * Builds the proxy fields for a create/update payload: a non-custom mode never carries a URL, so a
 * stale value can never be stored behind an `inherit` or `direct` selection.
 */
export function buildProviderProxyPayload(
  mode: ProviderProxyMode,
  proxyUrl: string,
): { proxyMode: ProviderProxyMode; proxyUrl: string | null } {
  return {
    proxyMode: mode,
    proxyUrl: mode === 'custom' ? proxyUrl.trim() : null,
  };
}
