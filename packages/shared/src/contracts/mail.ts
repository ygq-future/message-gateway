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

export const POLL_TRIGGERS = ['idle', 'poll', 'manual', 'replay'] as const;
export type PollTrigger = (typeof POLL_TRIGGERS)[number];

export const MAIL_FETCH_MODES = ['full', 'selective', 'oversized', 'empty'] as const;
export type MailFetchMode = (typeof MAIL_FETCH_MODES)[number];

export interface MailSyncTrace {
  pollLogId?: string;
  trigger?: PollTrigger;
  syncStartedAt: string;
  syncFinishedAt: string;
  syncDurationMs: number;
  connectionReused?: boolean;
  connectMs: number;
  openFolderMs: number;
  fetchMs: number;
  batchParseMs: number;
  persistMs: number;
  batchFetchedCount: number;
  batchEmittedCount: number;
  parseStartedAt?: string;
  parseFinishedAt?: string;
  parseMs: number;
  fetchMode?: MailFetchMode;
  rawBytes?: number;
  batchIndex?: number;
}

function finiteNonNegInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

/** Extracts a persisted `MailSyncTrace` from event metadata when present and structurally valid. */
export function extractMailSyncTrace(
  metadata: Record<string, unknown> | null | undefined,
): MailSyncTrace | undefined {
  if (!metadata) return undefined;
  const raw = metadata.mailSync;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const candidate = raw as Record<string, unknown>;
  const syncStartedAt =
    typeof candidate.syncStartedAt === 'string' ? candidate.syncStartedAt.trim() : '';
  const syncFinishedAt =
    typeof candidate.syncFinishedAt === 'string' ? candidate.syncFinishedAt.trim() : '';
  const syncDurationMs = finiteNonNegInt(candidate.syncDurationMs);
  const parseMs = finiteNonNegInt(candidate.parseMs);
  if (!syncStartedAt || !syncFinishedAt || syncDurationMs === undefined || parseMs === undefined) {
    return undefined;
  }
  const trigger =
    typeof candidate.trigger === 'string' &&
    (POLL_TRIGGERS as readonly string[]).includes(candidate.trigger)
      ? (candidate.trigger as PollTrigger)
      : undefined;
  const fetchMode =
    typeof candidate.fetchMode === 'string' &&
    (MAIL_FETCH_MODES as readonly string[]).includes(candidate.fetchMode)
      ? (candidate.fetchMode as MailFetchMode)
      : undefined;
  return {
    ...(typeof candidate.pollLogId === 'string' && candidate.pollLogId.trim()
      ? { pollLogId: candidate.pollLogId.trim() }
      : {}),
    ...(trigger ? { trigger } : {}),
    syncStartedAt,
    syncFinishedAt,
    syncDurationMs,
    ...(typeof candidate.connectionReused === 'boolean'
      ? { connectionReused: candidate.connectionReused }
      : {}),
    connectMs: finiteNonNegInt(candidate.connectMs) ?? 0,
    openFolderMs: finiteNonNegInt(candidate.openFolderMs) ?? 0,
    fetchMs: finiteNonNegInt(candidate.fetchMs) ?? 0,
    batchParseMs: finiteNonNegInt(candidate.batchParseMs) ?? parseMs,
    persistMs: finiteNonNegInt(candidate.persistMs) ?? 0,
    batchFetchedCount: finiteNonNegInt(candidate.batchFetchedCount) ?? 1,
    batchEmittedCount: finiteNonNegInt(candidate.batchEmittedCount) ?? 1,
    ...(typeof candidate.parseStartedAt === 'string' && candidate.parseStartedAt.trim()
      ? { parseStartedAt: candidate.parseStartedAt.trim() }
      : {}),
    ...(typeof candidate.parseFinishedAt === 'string' && candidate.parseFinishedAt.trim()
      ? { parseFinishedAt: candidate.parseFinishedAt.trim() }
      : {}),
    parseMs,
    ...(fetchMode ? { fetchMode } : {}),
    ...(finiteNonNegInt(candidate.rawBytes) !== undefined
      ? { rawBytes: finiteNonNegInt(candidate.rawBytes) }
      : {}),
    ...(finiteNonNegInt(candidate.batchIndex) !== undefined
      ? { batchIndex: finiteNonNegInt(candidate.batchIndex) }
      : {}),
  };
}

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
  pollLogId?: string | null;
  title?: string;
  senderAddress?: string;
  occurredAt?: string;
  imapRef?: ImapMessageRef;
  mailSync?: MailSyncTrace;
}

export interface OutboxAttachmentSummary {
  filename: string;
  contentType: string;
  size: number | null;
}

export interface OutboxDetailEvent {
  eventId: string;
  idempotencyKey: string;
  sourceKey: string;
  occurredAt: string;
  receivedAt: string;
  title: string;
  content: string;
  sender: { name?: string; address?: string };
  recipientName: string | null;
  recipientAddress: string | null;
  accountId: string | null;
  accountName: string | null;
  accountAddress: string | null;
  folder: string | null;
  uid: number | null;
  uidValidity: number | null;
  attachmentCount: number;
  attachments: OutboxAttachmentSummary[];
  truncated: boolean;
  originalLength: number | null;
  parseError: string | null;
  mailSync?: MailSyncTrace;
}

export interface OutboxDetail {
  entry: OutboxEntry;
  event: OutboxDetailEvent | null;
}

export interface OutboxDetailResponse {
  ok: true;
  detail: OutboxDetail;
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

export interface PollLogMessageSummary {
  uid: number;
  eventId: string;
  outboxId: string | null;
  subject: string;
  senderName: string | null;
  senderAddress: string | null;
  occurredAt: string | null;
  size: number | null;
  fetchMode: MailFetchMode;
  parseMs: number;
  emitted: boolean;
  parseError?: string | null;
}

export interface PollLogEntry {
  id: string;
  accountId: string;
  folder: string;
  status: PollLogStatus;
  fetchedCount: number;
  emittedCount: number;
  durationMs: number;
  trigger?: PollTrigger | null;
  connectionReused?: boolean | null;
  connectMs?: number | null;
  openFolderMs?: number | null;
  fetchMs?: number | null;
  parseMs?: number | null;
  persistMs?: number | null;
  messages?: PollLogMessageSummary[];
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

export interface PollLogDetailResponse {
  ok: true;
  log: PollLogEntry;
  messages: PollLogMessageSummary[];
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
