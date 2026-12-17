import type { PushFormat, PushProviderType } from '@mg/shared/contracts';
import { BINDING_DEFAULTS } from '../../defaults';
import type { ProviderProxyMode } from '../../server/providers/proxy';

export type ProviderTargetType = 'c2c' | 'group' | 'chat';
export type { ProviderProxyMode };
export type DeliveryJobStatus = 'pending' | 'processing' | 'delivered' | 'retrying' | 'dead_letter';
export type BindingSessionStatus =
  'starting' | 'listening' | 'matched' | 'expired' | 'cancelled' | 'failed';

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

export interface AuthStatusResponse {
  ok: true;
  authenticated: boolean;
  needsPasswordSetup: boolean;
  mode: 'production' | 'local';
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

export interface DeliveryListResponse {
  ok: true;
  items: DeliveryJob[];
  total: number;
  limit: number;
  offset: number;
  summary: {
    pending: number;
    processing: number;
    retrying: number;
    delivered: number;
    deadLetter: number;
  };
}

export interface DeliveryDetailResponse {
  ok: true;
  delivery: DeliveryJob;
  diagnostic: PushErrorDiagnostic | null;
}

export interface QuotaCounterItem {
  id: string;
  providerAccountId: string;
  providerAccountName: string;
  providerType: PushProviderType;
  targetType: ProviderTargetType;
  targetId: string;
  targetLabel?: string | null;
  quotaDate: string;
  sentCount: number;
  dailyLimit: number;
  warningThreshold: number;
  warningTriggered: boolean;
  updatedAt: string;
}

export interface OverviewResponse {
  ok: true;
  date: string;
  providers: {
    total: number;
    enabled: number;
    disabled: number;
    byType: Record<string, { total: number; enabled: number }>;
    accounts: ProviderAccount[];
  };
  channels: {
    total: number;
    enabled: number;
    totalBindings: number;
    activeBindings: number;
  };
  deliveries: {
    deliveredToday: number;
    totalDelivered: number;
    pending: number;
    processing: number;
    retrying: number;
    deadLetter: number;
  };
  quotas: QuotaCounterItem[];
  settings: {
    defaultProxyUrl: string | null;
    qqDailyQuotaLimit: number;
    qqDailyQuotaWarningThreshold: number;
  };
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
    internalApiTokenConfigured: boolean;
    internalApiTokenPreview: string | null;
    canChangePassword: boolean;
    canRotateInternalToken: boolean;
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

export interface BindingSession {
  id: string;
  providerAccountId: string;
  providerAccountName: string;
  providerType: PushProviderType;
  code: string;
  commandText: string;
  status: BindingSessionStatus;
  ttlSeconds: number;
  createdAt: string;
  expiresAt: string;
  remainingMs: number;
  matchedTarget: {
    targetType: ProviderTargetType;
    targetId: string;
    senderName: string | null;
    rawEventType?: string;
    capturedAt: string;
  } | null;
  error: string | null;
  diagnostic: PushErrorDiagnostic | null;
}

export class GatewayApiError extends Error {
  readonly status: number;
  readonly diagnostic?: PushErrorDiagnostic;

  constructor(message: string, status: number, diagnostic?: PushErrorDiagnostic) {
    super(message);
    this.name = 'GatewayApiError';
    this.status = status;
    this.diagnostic = diagnostic;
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
    const errorMsg =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof parsed.error === 'string' &&
      parsed.error.trim().length > 0
        ? parsed.error
        : `HTTP ${response.status}`;
    const diagnostic =
      parsed && typeof parsed === 'object' && 'diagnostic' in parsed
        ? (parsed.diagnostic as PushErrorDiagnostic | undefined)
        : undefined;
    throw new GatewayApiError(errorMsg, response.status, diagnostic);
  }

  return parsed as T;
}

export const gatewayApi = {
  // Auth
  getAuthStatus: () =>
    requestJson<AuthStatusResponse>('/api/auth/status', { skipUnauthorizedEvent: true }),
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
  logout: () =>
    requestJson<{ ok: true }>('/api/auth/logout', {
      method: 'POST',
      skipUnauthorizedEvent: true,
    }),
  changePassword: (currentPassword: string, newPassword: string) =>
    requestJson<{ ok: true }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  // Overview
  getOverview: () => requestJson<OverviewResponse>('/api/overview'),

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
  verifyDraftProvider: (payload: {
    providerType: PushProviderType;
    config: Record<string, unknown>;
    secret: Record<string, unknown>;
    proxyMode?: ProviderProxyMode;
    proxyUrl?: string | null;
  }) =>
    requestJson<VerifyCredentialsResponse>('/api/providers/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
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

  // Temporary binding sessions
  createBindingSession: (providerAccountId: string, ttlSeconds = BINDING_DEFAULTS.ttlMs / 1000) =>
    requestJson<{ ok: true; session: BindingSession }>('/api/binding-sessions', {
      method: 'POST',
      body: JSON.stringify({ providerAccountId, ttlSeconds }),
    }),
  getBindingSession: (id: string) =>
    requestJson<{ ok: true; session: BindingSession }>(
      `/api/binding-sessions/${encodeURIComponent(id)}`,
    ),
  cancelBindingSession: (id: string) =>
    requestJson<{ ok: true; session: BindingSession }>(
      `/api/binding-sessions/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  // Channels & Bindings
  listChannels: () => requestJson<{ ok: true; channels: ChannelAlias[] }>('/api/channels'),
  createChannel: (payload: {
    alias: string;
    displayName: string;
    description?: string | null;
    enabled?: boolean;
  }) =>
    requestJson<{ ok: true; channel: ChannelAlias }>('/api/channels', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateChannel: (
    id: string,
    payload: {
      alias?: string;
      displayName?: string;
      description?: string | null;
      enabled?: boolean;
    },
  ) =>
    requestJson<{ ok: true; channel: ChannelAlias }>(`/api/channels/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteChannel: (id: string) =>
    requestJson<{ ok: true; deletedId: string }>(`/api/channels/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  createBinding: (
    channelAliasId: string,
    payload: {
      providerAccountId: string;
      targetType: ProviderTargetType;
      targetId: string;
      targetLabel?: string | null;
      enabled?: boolean;
    },
  ) =>
    requestJson<{ ok: true; binding: ChannelBinding }>(
      `/api/channels/${encodeURIComponent(channelAliasId)}/bindings`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  updateBinding: (
    id: string,
    payload: {
      providerAccountId?: string;
      targetType?: ProviderTargetType;
      targetId?: string;
      targetLabel?: string | null;
      enabled?: boolean;
    },
  ) =>
    requestJson<{ ok: true; binding: ChannelBinding }>(`/api/bindings/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteBinding: (id: string) =>
    requestJson<{ ok: true; deletedId: string }>(`/api/bindings/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Deliveries & DLQ
  listDeliveries: (params?: {
    status?: DeliveryJobStatus;
    channelAlias?: string;
    limit?: number;
    offset?: number;
  }) => {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.channelAlias) query.set('channelAlias', params.channelAlias);
    if (params?.limit !== undefined) query.set('limit', String(params.limit));
    if (params?.offset !== undefined) query.set('offset', String(params.offset));
    const qs = query.toString();
    return requestJson<DeliveryListResponse>(`/api/deliveries${qs ? `?${qs}` : ''}`);
  },
  getDeliveryDetail: (id: string) =>
    requestJson<DeliveryDetailResponse>(`/api/deliveries/${encodeURIComponent(id)}`),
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
  revealInternalToken: () =>
    requestJson<{ ok: true; internalApiToken: string; internalApiTokenPreview: string }>(
      '/api/settings/internal-token/reveal',
      { method: 'POST' },
    ),
  verifyInternalToken: (token: string) =>
    requestJson<{ ok: true; matched: boolean }>('/api/settings/internal-token/verify', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),
  rotateInternalToken: () =>
    requestJson<{ ok: true; internalApiToken: string; internalApiTokenPreview: string }>(
      '/api/settings/internal-token/rotate',
      { method: 'POST' },
    ),
};

export function formatShortTimestamp(iso: string | null | undefined, locale: string): string {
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
