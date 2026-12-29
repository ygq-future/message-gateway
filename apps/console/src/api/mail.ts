import type {
  CollectorSettings,
  ImapReplayRequest,
  ImapReplayResponse,
  MailAccount,
  MailAccountInput,
  MailAccountSnapshot,
  MailAccountUpdate,
  MailProviderPreset,
  OutboxDetailResponse,
  OutboxEntry,
  OutboxRetryMode,
  OutboxStatus,
  PollLogDetailResponse,
  PollLogListResponse,
  ProbeInstruction,
  ProbeResponse,
  ProxyMode,
  PurgeResult,
  RetryBatchResult,
} from '@mg/shared/contracts';
import { queryString, requestJson } from './http';

export const mailApi = {
  // Mail accounts
  listPresets: () => requestJson<{ ok: true; presets: MailProviderPreset[] }>('/api/mail/presets'),
  listAccounts: (signal?: AbortSignal) =>
    requestJson<MailAccountSnapshot & { ok: true }>('/api/mail/accounts', { signal }),
  createAccount: (payload: MailAccountInput) =>
    requestJson<{ ok: true; account: MailAccount }>('/api/mail/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateAccount: (id: string, payload: MailAccountUpdate) =>
    requestJson<{ ok: true; account: MailAccount }>(
      `/api/mail/accounts/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),
  deleteAccount: (id: string) =>
    requestJson<{ ok: true }>(`/api/mail/accounts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  pollAccount: (id: string) =>
    requestJson<{ ok: boolean; accepted?: number; error?: string }>(
      `/api/mail/accounts/${encodeURIComponent(id)}/poll`,
      { method: 'POST' },
    ),
  probeConnection: (payload: ProbeInstruction) =>
    requestJson<ProbeResponse>('/api/mail/accounts/probe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  probeAccount: (
    id: string,
    options?: {
      password?: string;
      proxyMode?: ProxyMode;
      proxyUrl?: string | null;
    },
  ) =>
    requestJson<ProbeResponse>(`/api/mail/accounts/${encodeURIComponent(id)}/probe`, {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    }),
  resetCursors: (id: string, folder?: string) =>
    requestJson<{ ok: true; deletedCount: number }>(
      `/api/mail/accounts/${encodeURIComponent(id)}/cursors/reset`,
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
  }) => requestJson<PollLogListResponse>(`/api/mail/poll-logs${queryString(params)}`),
  getPollLog: (id: string) =>
    requestJson<PollLogDetailResponse>(`/api/mail/poll-logs/${encodeURIComponent(id)}`),
  getOutboxEntry: (id: string) =>
    requestJson<OutboxDetailResponse>(`/api/mail/outbox/${encodeURIComponent(id)}`),
  retryOutbox: (payload: { ids?: string[]; status?: OutboxStatus }) =>
    requestJson<RetryBatchResult>('/api/mail/outbox/retry', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  retryOutboxEntry: (id: string) =>
    requestJson<{ ok: true; mode: OutboxRetryMode; entry: OutboxEntry }>(
      `/api/mail/outbox/${encodeURIComponent(id)}/retry`,
      { method: 'POST' },
    ),
  purgeOutbox: (payload: { ids?: string[]; status?: OutboxStatus }) =>
    requestJson<PurgeResult>('/api/mail/outbox/purge', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  replayFromImap: (payload: ImapReplayRequest) =>
    requestJson<ImapReplayResponse>('/api/mail/replay', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Settings
  getSettings: () => requestJson<{ ok: true; settings: CollectorSettings }>('/api/mail/settings'),
};
