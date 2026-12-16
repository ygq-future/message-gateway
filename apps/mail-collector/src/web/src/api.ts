import type { MailMonitoring } from '../../server/imap/scheduler';

export type MailProviderPresetId = 'qq' | 'mail_163' | 'gmail' | 'icloud' | 'outlook' | 'custom';
export type FirstSyncPolicy = 'future_only' | 'latest_n';
export type MailProxyMode = 'inherit' | 'direct' | 'custom';
export type PollLogStatus = 'success' | 'baseline' | 'uidvalidity_reset' | 'error';
export type OutboxStatus = 'pending' | 'processing' | 'delivered' | 'failed';
export type OutboxHubStatus =
  | 'processing'
  | 'dispatched'
  | 'partial'
  | 'suppressed'
  | 'deduplicated'
  | 'unrouted'
  | 'failed'
  | 'legacy';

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

export interface PollFolderResult {
  folder: string;
  status: PollLogStatus;
  fetchedCount: number;
  emittedCount: number;
  durationMs: number;
  error?: string;
  errorCode?: string | null;
}

export interface PollAccountResult {
  ok: true;
  result: {
    accountId: string;
    folders: PollFolderResult[];
    fetchedCount: number;
    emittedCount: number;
  };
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

/** How an operator retry acts: pull a queued row forward, or replay a settled one. */
export type OutboxRetryMode = 'immediate' | 'replay';

/** For a queued row: never sent yet vs waiting out a backoff before the next automatic attempt. */
export type OutboxPendingPhase = 'first' | 'retry';

export interface OutboxEntry {
  id: string;
  eventId: string;
  idempotencyKey: string;
  sourceKey: string;
  status: OutboxStatus;
  attemptCount: number;
  /** Automatic attempts allowed before the row parks as `failed`. */
  maxAttemptCount: number;
  nextAttemptAt: number;
  lastError: string | null;
  lastStatusCode: number | null;
  createdAt: string;
  updatedAt: string;
  deliveredAt: string | null;
  /** Hub processing outcome reported asynchronously after transport acceptance. */
  hubStatus: OutboxHubStatus | null;
  hubStatusReason: string | null;
  hubUpdatedAt: string | null;
  hubAttempt: number | null;
  /** Server-computed eligibility for batch/single retry and delete actions. */
  retryable: boolean;
  retryMode: OutboxRetryMode | null;
  pendingPhase: OutboxPendingPhase | null;
  purgeable: boolean;
  title?: string;
  senderAddress?: string;
  occurredAt?: string;
}

export interface CollectorOverview {
  accounts: { total: number; enabled: number };
  outbox: {
    pending: number;
    processing: number;
    delivered: number;
    failed: number;
    total: number;
  };
  collected24h: number;
  lastPoll: {
    accountId: string;
    folder: string;
    status: PollLogStatus;
    startedAt: string;
    finishedAt: string;
    fetchedCount: number;
    emittedCount: number;
    error: string | null;
    errorCode: string | null;
  } | null;
}

export interface CollectorSettings {
  hubBaseUrl: string;
  paired: boolean;
  hasCustomInternalToken: boolean;
  internalApiTokenConfigured: boolean;
  proxyUrl: string | null;
}

export interface SettingsTestResult {
  ok: true;
  connected: boolean;
  latencyMs: number;
  service?: string | null;
  internalApiTokenConfigured?: boolean;
  error?: string;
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

export class CollectorApiError extends Error {
  readonly status: number;
  readonly issues?: Array<{ path: string; message: string }>;
  readonly code?: string;

  constructor(
    message: string,
    status: number,
    issues?: Array<{ path: string; message: string }>,
    code?: string,
  ) {
    super(message);
    this.name = 'CollectorApiError';
    this.status = status;
    this.issues = issues;
    this.code = code;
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
    const code =
      parsed &&
      typeof parsed === 'object' &&
      'code' in parsed &&
      typeof parsed.code === 'string' &&
      parsed.code.length > 0
        ? parsed.code
        : undefined;
    throw new CollectorApiError(errorMessage, response.status, issues, code);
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

export const collectorApi = {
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

  // Mail accounts
  listPresets: () => requestJson<{ ok: true; presets: MailProviderPreset[] }>('/api/presets'),
  listAccounts: (signal?: AbortSignal) =>
    requestJson<MailAccountSnapshot & { ok: true }>('/api/accounts', { signal }),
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
  deleteAccount: (id: string) =>
    requestJson<{ ok: true; deletedId: string }>(`/api/accounts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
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
  pollAccount: (id: string, folder?: string) =>
    requestJson<PollAccountResult>(`/api/accounts/${encodeURIComponent(id)}/poll`, {
      method: 'POST',
      body: JSON.stringify(folder ? { folder } : {}),
    }),

  // Overview & logs
  getOverview: () => requestJson<{ ok: true; overview: CollectorOverview }>('/api/overview'),
  listPollLogs: (params: { accountId?: string; status?: string; limit?: number }) =>
    requestJson<{ ok: true; logs: PollLogEntry[] }>(`/api/poll-logs${queryString(params)}`),
  listOutbox: (params: { status?: OutboxStatus; limit?: number }) =>
    requestJson<{ ok: true; entries: OutboxEntry[] }>(`/api/outbox${queryString(params)}`),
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
  updateSettings: (payload: {
    hubBaseUrl?: string;
    internalApiToken?: string;
    clearInternalToken?: boolean;
    proxyUrl?: string | null;
  }) =>
    requestJson<{ ok: true; settings: CollectorSettings }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  testSettings: () => requestJson<SettingsTestResult>('/api/settings/test', { method: 'POST' }),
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

export function formatEpochMs(value: number | null | undefined, locale: string): string {
  if (value === null || value === undefined) return '—';
  return formatTimestamp(new Date(value).toISOString(), locale);
}
