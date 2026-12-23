import type {
  AdminSource,
  AiFailureDetailResponse,
  AiFailureListResponse,
  AiFailureQuery,
  AiFailureSettingsResponse,
  AiModelListResult,
  AiPipelineStatus,
  AiPolicy,
  AiPolicyResponse,
  AiProviderAdmin,
  AiProviderInput,
  AiProviderTestResult,
  AiReadinessState,
  AuditListItem,
  AuditRecord,
  AuditStatus,
  AuthStatus,
  BackupProxyTestResponse,
  DryRunInput,
  DryRunResult,
  GatewayDeliveryStatusItem,
  GuardInstallation,
  GuardRemoteProbeResult,
  GuardSettings,
  GuardStatus,
  GuardTestResult,
  HubNetworkState,
  HubSettings,
  MailboxDiscovery,
  MailDedupSettings,
  MailDedupSettingsResponse,
  MessageDeliveryOutcomeSummary,
  MessageOutcome,
  NetworkUpdateInput,
  OverviewResponse,
  PausedSourceNotification,
  ProxyHealthSnapshot,
  ProxyMode,
  RedactionRule,
  RedactionRuleInput,
  RedactionTestResult,
  RoutingPushLocale,
  RoutingRule,
  RoutingRuleInput,
  SourceInput,
  SystemOneProbeRequest,
  SystemOneProbeResult,
  SystemOneSettingsInput,
  SystemOneSettingsView,
  SystemOneTestRequest,
  SystemOneTestResult,
  TwoFactorRecoveryResponse,
  TwoFactorSetupResponse,
  TwoFactorStatus,
} from '@mg/shared/contracts';
import { backupApi } from './backup';
import {
  buildProviderProxyPayload,
  chatApi,
  deliveryChannelNames,
  deliveryStatusTone,
  formatDeliveryChannelOption,
  isRedrivableDelivery,
} from './chat';
import { queryString, requestJson } from './http';
import { mailApi } from './mail';

export * from './http';
export {
  buildProviderProxyPayload,
  deliveryChannelNames,
  deliveryStatusTone,
  formatDeliveryChannelOption,
  isRedrivableDelivery,
};

export const api = {
  auth: {
    getStatus: () => requestJson<AuthStatus>('/api/auth/status', { skipUnauthorizedEvent: true }),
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
  },

  overview: {
    get: (hours?: number) =>
      requestJson<OverviewResponse>(`/api/overview${queryString({ hours })}`),
  },

  sources: {
    list: () => requestJson<{ ok: true; sources: AdminSource[] }>('/api/sources'),
    create: (payload: SourceInput) =>
      requestJson<{ ok: true; source: AdminSource }>('/api/sources', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    update: (id: string, payload: Omit<Partial<SourceInput>, 'key'>) =>
      requestJson<{ ok: true; source: AdminSource }>(`/api/sources/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    delete: (id: string) =>
      requestJson<{ ok: true }>(`/api/sources/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    generateSecret: () =>
      requestJson<{ ok: true; secret: string }>('/api/sources/generate-secret', { method: 'POST' }),
    listPausedNotifications: () =>
      requestJson<{ ok: true; paused: PausedSourceNotification[] }>(
        '/api/sources/notifications/paused',
      ),
    resumeNotification: (sourceRef: string) =>
      requestJson<{ ok: true; state: PausedSourceNotification }>(
        '/api/sources/notifications/resume',
        { method: 'PUT', body: JSON.stringify({ sourceRef }) },
      ),
  },

  redaction: {
    listRules: () => requestJson<{ ok: true; rules: RedactionRule[] }>('/api/redaction/rules'),
    createRule: (payload: RedactionRuleInput) =>
      requestJson<{ ok: true; rule: RedactionRule }>('/api/redaction/rules', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    updateRule: (id: string, payload: Partial<RedactionRuleInput>) =>
      requestJson<{ ok: true; rule: RedactionRule }>(
        `/api/redaction/rules/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: JSON.stringify(payload) },
      ),
    deleteRule: (id: string) =>
      requestJson<{ ok: true }>(`/api/redaction/rules/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    test: (text: string, ruleIds?: string[]) =>
      requestJson<RedactionTestResult>('/api/redaction/test', {
        method: 'POST',
        body: JSON.stringify({ text, ...(ruleIds ? { ruleIds } : {}) }),
      }),
  },

  ai: {
    getReadiness: () => requestJson<{ ok: true; readiness: AiReadinessState }>('/api/ai/readiness'),
    getSettings: () =>
      requestJson<{ ok: true; enabled: boolean; readiness?: AiReadinessState }>('/api/ai/settings'),
    updateSettings: (enabled: boolean) =>
      requestJson<{ ok: true; enabled: boolean; readiness?: AiReadinessState }>(
        '/api/ai/settings',
        {
          method: 'PUT',
          body: JSON.stringify({ enabled }),
        },
      ),
    getPolicy: () => requestJson<AiPolicyResponse>('/api/ai/policy'),
    updatePolicy: (policy: Partial<AiPolicy>) =>
      requestJson<AiPolicyResponse>('/api/ai/policy', {
        method: 'PUT',
        body: JSON.stringify(policy),
      }),
    listProviders: () =>
      requestJson<{ ok: true; providers: AiProviderAdmin[]; readiness?: AiReadinessState }>(
        '/api/ai/providers',
      ),
    listModels: (input: {
      providerId?: string;
      baseUrl?: string;
      apiKey?: string;
      proxyMode?: ProxyMode;
      proxyUrl?: string | null;
    }) =>
      requestJson<AiModelListResult>('/api/ai/models', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    createProvider: (payload: AiProviderInput) =>
      requestJson<{ ok: true; provider: AiProviderAdmin; readiness?: AiReadinessState }>(
        '/api/ai/providers',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      ),
    updateProvider: (id: string, payload: Partial<AiProviderInput>) =>
      requestJson<{ ok: true; provider: AiProviderAdmin; readiness?: AiReadinessState }>(
        `/api/ai/providers/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: JSON.stringify(payload) },
      ),
    deleteProvider: (id: string) =>
      requestJson<{ ok: true; readiness?: AiReadinessState }>(
        `/api/ai/providers/${encodeURIComponent(id)}`,
        {
          method: 'DELETE',
        },
      ),
    testProvider: (id: string) =>
      requestJson<
        AiProviderTestResult & { provider?: AiProviderAdmin; readiness?: AiReadinessState }
      >(`/api/ai/providers/${encodeURIComponent(id)}/test`, {
        method: 'POST',
      }),
    testAllProviders: () =>
      requestJson<{
        ok: true;
        results: Array<AiProviderTestResult & { providerId: string }>;
        providers: AiProviderAdmin[];
        readiness: AiReadinessState;
      }>('/api/ai/providers/test-all', { method: 'POST' }),
    listFailures: (params: AiFailureQuery) =>
      requestJson<AiFailureListResponse>(`/api/ai/failures${queryString({ ...params })}`),
    getFailure: (id: string) =>
      requestJson<AiFailureDetailResponse>(`/api/ai/failures/${encodeURIComponent(id)}`),
    deleteFailure: (id: string) =>
      requestJson<{ ok: true; deleted: number }>(`/api/ai/failures/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    clearFailures: () =>
      requestJson<{ ok: true; deleted: number }>('/api/ai/failures', { method: 'DELETE' }),
    getFailureSettings: () => requestJson<AiFailureSettingsResponse>('/api/ai/failures/settings'),
    updateFailureSettings: (retentionDays: number) =>
      requestJson<AiFailureSettingsResponse>('/api/ai/failures/settings', {
        method: 'PUT',
        body: JSON.stringify({ retentionDays }),
      }),
  },

  routing: {
    listRules: () => requestJson<{ ok: true; rules: RoutingRule[] }>('/api/routing/rules'),
    createRule: (payload: RoutingRuleInput) =>
      requestJson<{ ok: true; rule: RoutingRule }>('/api/routing/rules', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    updateRule: (id: string, payload: Partial<RoutingRuleInput>) =>
      requestJson<{ ok: true; rule: RoutingRule }>(`/api/routing/rules/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    deleteRule: (id: string) =>
      requestJson<{ ok: true }>(`/api/routing/rules/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    reorderRules: (ids: string[]) =>
      requestJson<{ ok: true; rules: RoutingRule[] }>('/api/routing/rules/order', {
        method: 'PUT',
        body: JSON.stringify({ ids }),
      }),
    upgradeDefaultTemplates: () =>
      requestJson<{ ok: true; rules: RoutingRule[]; upgraded: number }>(
        '/api/routing/rules/upgrade-defaults',
        { method: 'POST' },
      ),
    getPushLocale: () =>
      requestJson<{ ok: true; pushLocale: RoutingPushLocale }>('/api/routing/push-locale'),
    updatePushLocale: (pushLocale: RoutingPushLocale) =>
      requestJson<{ ok: true; pushLocale: RoutingPushLocale }>('/api/routing/push-locale', {
        method: 'PUT',
        body: JSON.stringify({ pushLocale }),
      }),
    listMailboxes: (refresh?: boolean) =>
      requestJson<MailboxDiscovery>(
        `/api/discovery/mailboxes${queryString({ refresh: refresh ? 1 : undefined })}`,
      ),
  },

  audits: {
    list: (params: {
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
    get: (id: string) =>
      requestJson<{
        ok: true;
        audit: AuditRecord;
        deliveryOutcome?: MessageDeliveryOutcomeSummary;
        deliveries?: GatewayDeliveryStatusItem[];
        gatewayState?: { online: boolean; error?: string };
      }>(`/api/audits/${encodeURIComponent(id)}`),
    retryDelivery: (auditId: string, deliveryId: string) =>
      requestJson<{ ok: boolean; delivery?: GatewayDeliveryStatusItem; error?: string }>(
        `/api/audits/${encodeURIComponent(auditId)}/deliveries/${encodeURIComponent(deliveryId)}/retry`,
        { method: 'POST' },
      ),
  },

  dryRun: {
    run: (payload: DryRunInput) =>
      requestJson<DryRunResult>('/api/dry-run', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
  },

  settings: {
    get: () => requestJson<HubSettings>('/api/settings'),
    update: (payload: { defaultProxyUrl?: string | null; messageRetentionDays?: number }) =>
      requestJson<HubSettings>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    getMailDedup: () => requestJson<MailDedupSettingsResponse>('/api/settings/mail-dedup'),
    updateMailDedup: (settings: MailDedupSettings) =>
      requestJson<MailDedupSettingsResponse>('/api/settings/mail-dedup', {
        method: 'PUT',
        body: JSON.stringify(settings),
      }),
    clearMailDedupRecords: () =>
      requestJson<MailDedupSettingsResponse>('/api/settings/mail-dedup/records', {
        method: 'DELETE',
      }),
  },

  network: {
    get: () => requestJson<{ ok: true; network: HubNetworkState }>('/api/network'),
    update: (payload: NetworkUpdateInput) =>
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
  },

  guard: {
    get: () => requestJson<GuardStatus>('/api/guard'),
    update: (settings: GuardSettings) =>
      requestJson<GuardStatus>('/api/guard', {
        method: 'PUT',
        body: JSON.stringify(settings),
      }),
    install: () => requestJson<GuardStatus>('/api/guard/install', { method: 'POST' }),
    download: () => requestJson<GuardStatus>('/api/guard/download', { method: 'POST' }),
    probeRemote: (remoteUrl: string) =>
      requestJson<GuardRemoteProbeResult & { ok: true }>('/api/guard/probe', {
        method: 'POST',
        body: JSON.stringify({ remoteUrl }),
      }),
    retry: () => requestJson<GuardStatus>('/api/guard/retry', { method: 'POST' }),
    getInstallation: () => requestJson<GuardInstallation>('/api/guard/installation'),
    test: (text: string) =>
      requestJson<GuardTestResult>('/api/guard/test', {
        method: 'POST',
        body: JSON.stringify({ text }),
      }),
    delete: () => requestJson<GuardStatus>('/api/guard', { method: 'DELETE' }),
  },

  systemOne: {
    get: () => requestJson<{ ok: true; settings: SystemOneSettingsView }>('/api/systemone'),
    update: (payload: SystemOneSettingsInput) =>
      requestJson<{ ok: true; settings: SystemOneSettingsView }>('/api/systemone', {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    probe: (payload: SystemOneProbeRequest) =>
      requestJson<SystemOneProbeResult & { ok: true; settings: SystemOneSettingsView }>(
        '/api/systemone/probe',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      ),
    test: (payload: SystemOneTestRequest) =>
      requestJson<SystemOneTestResult & { ok: true }>('/api/systemone/test', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
  },

  chat: chatApi,
  mail: mailApi,
  backup: backupApi,
};
