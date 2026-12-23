import type {
  BindingSessionSnapshot,
  ChannelAlias,
  ChannelAliasSummary,
  DeliveryJob,
  DeliveryJobStatus,
  GatewaySettings,
  GatewaySettingsResponse,
  MessageDeliveryListParams,
  MessageDeliveryListResponse,
  ProviderAccount,
  ProviderAccountCreateInput,
  ProviderAccountUpdateInput,
  ProviderVerifyInput,
  ProxyMode,
  PushProviderType,
  PushTargetType,
  VerifyCredentialsResponse,
} from '@mg/shared/contracts';
import { queryString, requestJson } from './http';

export const chatApi = {
  // Providers
  listProviders: (providerType?: PushProviderType) =>
    requestJson<{ ok: true; accounts: ProviderAccount[] }>(
      `/api/chat/providers${queryString({ providerType })}`,
    ),
  createProvider: (payload: ProviderAccountCreateInput) =>
    requestJson<{ ok: true; account: ProviderAccount }>('/api/chat/providers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateProvider: (id: string, payload: ProviderAccountUpdateInput) =>
    requestJson<{ ok: true; account: ProviderAccount }>(
      `/api/chat/providers/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),
  deleteProvider: (id: string) =>
    requestJson<{ ok: true; deletedId: string }>(`/api/chat/providers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  verifyProvider: (payload: ProviderVerifyInput) =>
    requestJson<VerifyCredentialsResponse>('/api/chat/providers/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  verifySavedProvider: (id: string, overrides?: Omit<ProviderVerifyInput, 'providerAccountId'>) =>
    requestJson<VerifyCredentialsResponse>(`/api/chat/providers/${encodeURIComponent(id)}/verify`, {
      method: 'POST',
      body: JSON.stringify(overrides ?? {}),
    }),

  // Destinations & groups
  listDestinations: () =>
    requestJson<{
      ok: boolean;
      destinations: ChannelAliasSummary[];
      stale: boolean;
      offline?: boolean;
      error?: string;
    }>('/api/chat/destinations'),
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
    requestJson<{ ok: true; destination: ChannelAliasSummary }>('/api/chat/destinations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateDestination: (
    id: string,
    payload: { displayName?: string; targetLabel?: string | null; enabled?: boolean },
  ) =>
    requestJson<{ ok: true; destination: ChannelAliasSummary }>(
      `/api/chat/destinations/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    ),
  deleteDestination: (id: string) =>
    requestJson<{ ok: true }>(`/api/chat/channels/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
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
    }>(`/api/chat/destinations/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),
  createDestinationGroup: (payload: {
    displayName: string;
    description?: string | null;
    enabled?: boolean;
    memberAliases: string[];
  }) =>
    requestJson<{ ok: true; group: ChannelAliasSummary }>('/api/chat/destination-groups', {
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
      `/api/chat/destination-groups/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    ),

  // Guided binding sessions
  createBindingSession: (providerAccountId: string) =>
    requestJson<{ ok: true; session: BindingSessionSnapshot }>('/api/chat/binding-sessions', {
      method: 'POST',
      body: JSON.stringify({ providerAccountId }),
    }),
  getBindingSession: (id: string) =>
    requestJson<{ ok: true; session: BindingSessionSnapshot }>(
      `/api/chat/binding-sessions/${encodeURIComponent(id)}`,
    ),
  cancelBindingSession: (id: string) =>
    requestJson<{ ok: true }>(`/api/chat/binding-sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Channels
  listChannels: () => requestJson<{ ok: true; channels: ChannelAlias[] }>('/api/chat/channels'),

  // Unified message deliveries (audit history + mail outbox + target deliveries)
  listMessageDeliveries: (params?: MessageDeliveryListParams) =>
    requestJson<MessageDeliveryListResponse>(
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
      `/api/chat/deliveries/${encodeURIComponent(id)}/redrive`,
      { method: 'POST' },
    ),
  redriveDeliveriesBatch: (payload: {
    ids?: string[];
    status?: 'dead_letter' | 'retrying';
    channelAlias?: string;
  }) =>
    requestJson<{ ok: true; redrivenCount: number; ids: string[] }>(
      '/api/chat/deliveries/redrive',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  // Settings
  getSettings: () => requestJson<GatewaySettingsResponse>('/api/chat/settings'),
  updateSettings: (patch: Partial<GatewaySettings>) =>
    requestJson<{ ok: true; settings: GatewaySettings }>('/api/chat/settings', {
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

/**
 * Builds the proxy fields for a create/update payload: a non-custom mode never carries a URL, so a
 * stale value can never be stored behind an `inherit` or `direct` selection.
 */
export function buildProviderProxyPayload(
  mode: ProxyMode,
  proxyUrl: string,
): { proxyMode: ProxyMode; proxyUrl: string | null } {
  return {
    proxyMode: mode,
    proxyUrl: mode === 'custom' ? proxyUrl.trim() : null,
  };
}
