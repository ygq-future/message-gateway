import type { ProxyMode } from '../proxy';
import type { MailMonitoringSnapshot } from './events';

export type OutboxStatus = 'pending' | 'processing' | 'delivered' | 'failed';
export const OUTBOX_HUB_STATUSES = [
  'processing',
  'dispatched',
  'partial',
  'suppressed',
  'deduplicated',
  'unrouted',
  'failed',
  'legacy',
] as const;
export type OutboxHubStatus = (typeof OUTBOX_HUB_STATUSES)[number];
export type OutboxRetryMode = 'immediate' | 'replay';
export type OutboxPendingPhase = 'first' | 'retry';

export interface ImapMessageRef {
  accountId: string;
  folder: string;
  uid: number;
  uidValidity?: number;
}

/** Extracts a valid IMAP replay locator from event metadata, or returns `undefined` if incomplete. */
export function extractImapMessageRef(
  metadata: Record<string, unknown> | null | undefined,
): ImapMessageRef | undefined {
  if (!metadata) return undefined;
  const accountId = typeof metadata.accountId === 'string' ? metadata.accountId.trim() : '';
  const folder = typeof metadata.folder === 'string' ? metadata.folder.trim() : '';
  const uid =
    typeof metadata.uid === 'number' && Number.isSafeInteger(metadata.uid) && metadata.uid > 0
      ? metadata.uid
      : null;
  if (!accountId || !folder || uid === null) return undefined;
  const uidValidity =
    typeof metadata.uidValidity === 'number' &&
    Number.isSafeInteger(metadata.uidValidity) &&
    metadata.uidValidity >= 0
      ? metadata.uidValidity
      : undefined;
  return {
    accountId,
    folder,
    uid,
    ...(uidValidity !== undefined ? { uidValidity } : {}),
  };
}

export interface ImapReplayRequest extends ImapMessageRef {
  sourceEventId?: string;
}

export interface ImapReplayResponse {
  ok: true;
  eventId: string;
  entry: OutboxEntry;
}

export interface OutboxEntry {
  id: string;
  eventId: string;
  idempotencyKey: string;
  sourceKey: string;
  status: OutboxStatus;
  attemptCount: number;
  maxAttemptCount: number;
  nextAttemptAt: number;
  lastError: string | null;
  lastStatusCode: number | null;
  createdAt: string;
  updatedAt: string;
  deliveredAt: string | null;
  hubStatus: OutboxHubStatus | null;
  hubStatusReason: string | null;
  hubUpdatedAt: string | null;
  hubAttempt: number | null;
  retryable: boolean;
  retryMode: OutboxRetryMode | null;
  pendingPhase: OutboxPendingPhase | null;
  purgeable: boolean;
  title?: string;
  senderAddress?: string;
  occurredAt?: string;
  imapRef?: ImapMessageRef;
}

export type MailProviderPresetId = 'qq' | 'mail_163' | 'gmail' | 'icloud' | 'outlook' | 'custom';
export type FirstSyncPolicy = 'future_only' | 'latest_n';
export const POLL_LOG_STATUSES = ['success', 'baseline', 'uidvalidity_reset', 'error'] as const;
export type PollLogStatus = (typeof POLL_LOG_STATUSES)[number];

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
  proxyMode: ProxyMode;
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
  monitoring: Record<string, MailMonitoringSnapshot>;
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
  proxyMode: ProxyMode;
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
  proxyMode: ProxyMode;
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
  firstSyncPolicy?: FirstSyncPolicy;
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
