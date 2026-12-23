import type {
  ChannelAliasSummary,
  GatewayDeliveryStatusItem,
  MailDedupMatch,
  MailDedupSettings,
  PushProviderType,
  PushTargetType,
} from '@mg/shared/contracts';
import type { AiPolicy } from '@mg/shared/contracts';
import type {
  BackupProxyTestResponse,
  GuardInstallation,
  GuardRemoteProbeResult,
  GuardSettings,
  GuardStatus,
  GuardTestResult,
  ProxyHealthSnapshot,
  SystemOneProbeRequest,
  SystemOneProbeResult,
  SystemOneSettingsInput,
  SystemOneSettingsView,
  SystemOneTestRequest,
  SystemOneTestResult,
} from '@mg/shared/contracts';
import type { MessageDeliveryOutcomeSummary, MessageOutcome } from '@mg/shared/contracts';
import type { PlaceholderType } from '@mg/shared/contracts';
import { queryString, requestJson } from './http';
import type {
  AiFailureDetailResponse,
  AiFailureListResponse,
  AiFailureQuery,
  AiFailureSettingsResponse,
  AiModelListResult,
  AiPipelineStatus,
  AiPolicyResponse,
  AiProviderAdmin,
  AiProviderInput,
  AiProviderTestResult,
  AiReadinessState,
  BindingSessionSnapshot,
  GatewayProviderAccount,
  MailboxDiscovery,
  PausedSourceNotification,
  RoutingPushLocale,
  RoutingRule,
  RoutingRuleInput,
} from './types-ai-routing';
import type {
  AuditListItem,
  AuditRecord,
  AuditStatus,
  DryRunInput,
  DryRunResult,
} from './types-audits';
import type {
  AdminSource,
  AuthStatus,
  HubNetworkState,
  HubSettings,
  MailDedupSettingsResponse,
  NetworkUpdateInput,
  OverviewResponse,
  RedactionRule,
  RedactionRuleInput,
  RedactionTestResult,
  SourceInput,
  TwoFactorRecoveryResponse,
  TwoFactorSetupResponse,
  TwoFactorStatus,
} from './types-sources';

export type {
  GatewayDeliveryStatusItem,
  MailDedupMatch,
  MessageDeliveryOutcomeSummary,
  MessageOutcome,
  PlaceholderType,
  PushProviderType,
  PushTargetType,
};
export * from './http';
export * from './types-sources';
export * from './types-ai-routing';
export * from './types-audits';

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
    requestJson<{ ok: true; mfaRequired?: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
      skipUnauthorizedEvent: true,
    }),
  verifyMfa: (code: string) =>
    requestJson<{ ok: true; usedRecoveryCode?: boolean; remainingRecoveryCodes?: number }>(
      '/api/auth/2fa/verify',
      {
        method: 'POST',
        body: JSON.stringify({ code }),
        skipUnauthorizedEvent: true,
      },
    ),
  logout: () => requestJson<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
  logoutAll: () => requestJson<{ ok: true }>('/api/auth/logout-all', { method: 'POST' }),
  changePassword: (currentPassword: string, newPassword: string) =>
    requestJson<{ ok: true }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  getTwoFactorStatus: () => requestJson<TwoFactorStatus>('/api/auth/2fa/status'),
  setupTwoFactor: (currentPassword: string) =>
    requestJson<TwoFactorSetupResponse>('/api/auth/2fa/setup', {
      method: 'POST',
      body: JSON.stringify({ currentPassword }),
    }),
  confirmTwoFactor: (code: string) =>
    requestJson<TwoFactorRecoveryResponse & { enabled: true }>('/api/auth/2fa/confirm', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),
  disableTwoFactor: (currentPassword: string, code: string) =>
    requestJson<{ ok: true; enabled: false }>('/api/auth/2fa/disable', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, code }),
    }),
  regenerateRecoveryCodes: (currentPassword: string, code: string) =>
    requestJson<TwoFactorRecoveryResponse>('/api/auth/2fa/recovery-codes/regenerate', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, code }),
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
  listMailboxes: (refresh?: boolean) =>
    requestJson<MailboxDiscovery>(
      `/api/discovery/mailboxes${queryString({ refresh: refresh ? 1 : undefined })}`,
    ),

  // Destinations & Chat module routes (direct under /api/chat)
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
  listGatewayProviders: (providerType?: PushProviderType) =>
    requestJson<{ ok: true; accounts: GatewayProviderAccount[] }>(
      `/api/chat/providers${queryString({ providerType })}`,
    ),
  createGatewayProvider: (payload: Record<string, unknown>) =>
    requestJson<{ ok: true; account: GatewayProviderAccount }>('/api/chat/providers', {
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
    }>('/api/chat/providers/verify', { method: 'POST', body: JSON.stringify(payload) }),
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

  // Source Notifications & Mail module routes (direct under /api/mail)
  listPausedSourceNotifications: () =>
    requestJson<{ ok: true; paused: PausedSourceNotification[] }>(
      '/api/sources/notifications/paused',
    ),
  resumeSourceNotification: (sourceRef: string) =>
    requestJson<{ ok: true; state: PausedSourceNotification }>(
      '/api/sources/notifications/resume',
      { method: 'PUT', body: JSON.stringify({ sourceRef }) },
    ),
  deleteMailbox: (id: string) =>
    requestJson<{ ok: true }>(`/api/mail/accounts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  pollMailbox: (id: string) =>
    requestJson<{ ok: boolean; accepted?: number; error?: string }>(
      `/api/mail/accounts/${encodeURIComponent(id)}/poll`,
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
  updateSettings: (payload: { defaultProxyUrl?: string | null; messageRetentionDays?: number }) =>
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
  getProxyStatus: () =>
    requestJson<ProxyHealthSnapshot & { ok: true }>('/api/network/proxy/status'),
  testProxy: (proxyUrl?: string | null) =>
    requestJson<BackupProxyTestResponse>('/api/network/proxy/test', {
      method: 'POST',
      body: JSON.stringify({ proxyUrl: proxyUrl ?? null }),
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
  probeGuardRemote: (remoteUrl: string) =>
    requestJson<GuardRemoteProbeResult & { ok: true }>('/api/guard/probe', {
      method: 'POST',
      body: JSON.stringify({ remoteUrl }),
    }),
  retryGuard: () => requestJson<GuardStatus>('/api/guard/retry', { method: 'POST' }),
  getGuardInstallation: () => requestJson<GuardInstallation>('/api/guard/installation'),
  testGuard: (text: string) =>
    requestJson<GuardTestResult>('/api/guard/test', {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  deleteGuard: () => requestJson<GuardStatus>('/api/guard', { method: 'DELETE' }),

  // System One fast-path gate
  getSystemOne: () => requestJson<{ ok: true; settings: SystemOneSettingsView }>('/api/systemone'),
  updateSystemOne: (payload: SystemOneSettingsInput) =>
    requestJson<{ ok: true; settings: SystemOneSettingsView }>('/api/systemone', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  probeSystemOne: (payload: SystemOneProbeRequest) =>
    requestJson<SystemOneProbeResult & { ok: true; settings: SystemOneSettingsView }>(
      '/api/systemone/probe',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  testSystemOne: (payload: SystemOneTestRequest) =>
    requestJson<SystemOneTestResult & { ok: true }>('/api/systemone/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
