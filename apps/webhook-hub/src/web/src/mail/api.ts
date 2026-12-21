import {
  formatTimestamp,
  queryString,
  requestJson as hubRequestJson,
  type OutboxEntry,
  type OutboxHubStatus,
  type OutboxPendingPhase,
  type OutboxRetryMode,
  type OutboxStatus,
} from '../api';

export type { OutboxEntry, OutboxHubStatus, OutboxPendingPhase, OutboxRetryMode, OutboxStatus };

export type MailProviderPresetId = 'qq' | 'mail_163' | 'gmail' | 'icloud' | 'outlook' | 'custom';
export type FirstSyncPolicy = 'future_only' | 'latest_n';
export type MailProxyMode = 'inherit' | 'direct' | 'custom';
export type PollLogStatus = 'success' | 'baseline' | 'uidvalidity_reset' | 'error';

export interface AuthStatus {
  ok: true;
  authenticated: boolean;
  needsPasswordSetup: boolean;
  mode: 'production' | 'local';
}

export interface MailProviderPreset {
  id: MailProviderPresetId;
  label: string;
  host: string;
  port: number;
  secure: boolean;
  hint: string;
}

export interface MailAccount {
  id: string;
  name: string;
  providerPreset: MailProviderPresetId;
  emailAddress: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  username: string;
  authType: string;
  hasSecret: boolean;
  folders: string[];
  pollIntervalSeconds: number;
  firstSyncPolicy: FirstSyncPolicy;
  latestN: number;
  bodyMaxChars: number;
  enabled: boolean;
  proxyMode: MailProxyMode;
  proxyUrl: string | null;
  lastPolledAt: string | null;
  lastPollStatus: string | null;
  lastError: string | null;
  lastErrorCode: string | null;
  createdAt: string;
  updatedAt: string;
}

export type MailMonitoring =
  | { mode: 'idle'; folders: string[]; total: number }
  | { mode: 'connecting' | 'reconnecting' | 'polling' | 'error' };
export interface MailAccountSnapshot {
  accounts: MailAccount[];
  monitoring: Record<string, MailMonitoring>;
}

export interface MailAccountInput {
  /** Optional: the server derives these from the email address and provider preset. */
  name?: string;
  providerPreset: MailProviderPresetId;
  emailAddress: string;
  imapHost?: string;
  imapPort: number;
  imapSecure: boolean;
  username?: string;
  password: string;
  folders: string[];
  pollIntervalSeconds: number;
  firstSyncPolicy: FirstSyncPolicy;
  latestN: number;
  bodyMaxChars: number;
  enabled: boolean;
  proxyMode: MailProxyMode;
  proxyUrl: string | null;
}

export type MailAccountUpdate = Partial<Omit<MailAccountInput, 'password'>> & {
  password?: string;
};

export interface ProbeInstruction {
  providerPreset: MailProviderPresetId;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  username: string;
  password: string;
  proxyMode: MailProxyMode;
  proxyUrl: string | null;
}

export interface ProbeFolder {
  path: string;
  name: string;
  delimiter: string;
  specialUse: string | null;
  exists: number;
  uidNext: number;
  uidValidity: number;
}

export interface ProbeResponse {
  ok: true;
  folders: ProbeFolder[];
  latencyMs: number;
}

export interface PollLogEntry {
  id: string;
  accountId: string;
  folder: string;
  status: PollLogStatus;
  fetchedCount: number;
  emittedCount: number;
  durationMs: number;
  error: string | null;
  errorCode: string | null;
  startedAt: string;
  finishedAt: string;
}

export interface PollLogListResponse {
  ok: true;
  logs: PollLogEntry[];
  total: number;
  limit: number;
  offset: number;
}

export interface CollectorSettings {
  proxyUrl: string | null;
}

export interface RetryBatchResult {
  ok: true;
  retriedCount: number;
  ids: string[];
  /** Rows pulled forward without a new dispatch generation, so the Hub deduplicates them. */
  immediateIds: string[];
  /** Rows replayed with a new dispatch generation. */
  replayIds: string[];
  skippedIds: string[];
}

export interface PurgeResult {
  ok: true;
  purgedCount: number;
  ids: string[];
  skippedIds: string[];
}

function requestJson<T>(
  path: string,
  init?: RequestInit & { skipUnauthorizedEvent?: boolean },
): Promise<T> {
  return hubRequestJson<T>(path.replace(/^\/api/, '/api/mail'), init);
}

export const collectorApi = {
  // Mail accounts
  listPresets: () => requestJson<{ ok: true; presets: MailProviderPreset[] }>('/api/presets'),
  listAccounts: (signal?: AbortSignal) =>
    requestJson<MailAccountSnapshot & { ok: true }>('/api/accounts', { signal }),
  waitForMonitoring: (since: string, signal?: AbortSignal) =>
    requestJson<{ ok: true; changed: boolean; monitoring: MailAccountSnapshot['monitoring'] }>(
      `/api/accounts/monitoring/wait?since=${encodeURIComponent(since)}`,
      { signal },
    ),
  createAccount: (payload: MailAccountInput) =>
    requestJson<{ ok: true; account: MailAccount }>('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateAccount: (id: string, payload: MailAccountUpdate) =>
    requestJson<{ ok: true; account: MailAccount }>(`/api/accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  probeConnection: (payload: ProbeInstruction) =>
    requestJson<ProbeResponse>('/api/accounts/probe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  probeAccount: (
    id: string,
    options?: {
      password?: string;
      proxyMode?: MailProxyMode;
      proxyUrl?: string | null;
    },
  ) =>
    requestJson<ProbeResponse>(`/api/accounts/${encodeURIComponent(id)}/probe`, {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    }),
  resetCursors: (id: string, folder?: string) =>
    requestJson<{ ok: true; deletedCount: number }>(
      `/api/accounts/${encodeURIComponent(id)}/cursors/reset`,
      {
        method: 'POST',
        body: JSON.stringify(folder ? { folder } : {}),
      },
    ),
  // Logs & outbox
  listPollLogs: (params: {
    accountId?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }) => requestJson<PollLogListResponse>(`/api/poll-logs${queryString(params)}`),
  retryOutbox: (payload: { ids?: string[]; status?: OutboxStatus }) =>
    requestJson<RetryBatchResult>('/api/outbox/retry', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  retryOutboxEntry: (id: string) =>
    requestJson<{ ok: true; mode: OutboxRetryMode; entry: OutboxEntry }>(
      `/api/outbox/${encodeURIComponent(id)}/retry`,
      { method: 'POST' },
    ),
  purgeOutbox: (payload: { ids?: string[]; status?: OutboxStatus }) =>
    requestJson<PurgeResult>('/api/outbox/purge', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Settings
  getSettings: () => requestJson<{ ok: true; settings: CollectorSettings }>('/api/settings'),
};

export { formatTimestamp };

export function formatEpochMs(value: number | null | undefined, locale: string): string {
  if (value === null || value === undefined) return '—';
  return formatTimestamp(new Date(value).toISOString(), locale);
}
