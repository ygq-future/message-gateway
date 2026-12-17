import {
  INTERNAL_MAIL_SOURCE_KEY,
  mailOutboxLookupResponseSchema,
  mailboxListResponseSchema,
  type MailEventStatusCallback,
  type MailOutboxLookupItem,
  type MailboxSummary,
} from '@mg/shared';
import { asc, desc, inArray } from 'drizzle-orm';
import { parseFoldersJson } from '../accounts';
import { mailAccounts, pushOutbox, type MailCollectorDbHandle, type MailAccountRow } from '../db';
import { applyHubStatus } from '../outbox/status';
import type { MailCollectorRuntime } from '../runtime';

/** Converts a stored account into the mailbox contract consumed by Webhook Hub. */
export function toMailboxSummary(row: MailAccountRow): MailboxSummary {
  return {
    id: row.id,
    name: row.name,
    emailAddress: row.emailAddress,
    providerPreset: row.providerPreset,
    enabled: row.enabled,
    folders: parseFoldersJson(row.foldersJson),
    pollIntervalSeconds: row.pollIntervalSeconds,
    imapHost: row.imapHost,
    imapPort: row.imapPort,
    imapSecure: row.imapSecure,
    username: row.username,
    firstSyncPolicy: row.firstSyncPolicy === 'latest_n' ? 'latest_n' : 'future_only',
    latestN: row.latestN,
    bodyMaxChars: row.bodyMaxChars,
    proxyMode: row.proxyMode === 'direct' || row.proxyMode === 'custom' ? row.proxyMode : 'inherit',
    proxyUrl: row.proxyUrl,
    lastPolledAt: row.lastPolledAt,
    lastPollStatus: row.lastPollStatus,
    lastError: row.lastError,
    lastErrorCode: row.lastErrorCode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function listMailboxSummaries(handle: MailCollectorDbHandle) {
  return handle.db
    .select()
    .from(mailAccounts)
    .orderBy(asc(mailAccounts.createdAt), asc(mailAccounts.id))
    .all()
    .map(toMailboxSummary);
}

export function getMailboxListPayload(runtime: MailCollectorRuntime) {
  return mailboxListResponseSchema.parse({
    ok: true,
    mailboxes: listMailboxSummaries(runtime.db),
  });
}

export function lookupMailOutbox(
  handle: MailCollectorDbHandle,
  eventIds: readonly string[],
): { ok: true; items: MailOutboxLookupItem[] } | { ok: false; items: []; error: string } {
  const ids = eventIds.map((item) => item.trim()).filter(Boolean);
  if (ids.length === 0) return { ok: true, items: [] };
  try {
    const rows = handle.db
      .select()
      .from(pushOutbox)
      .where(inArray(pushOutbox.eventId, ids))
      .orderBy(desc(pushOutbox.createdAt))
      .limit(100)
      .all();
    const payload = mailOutboxLookupResponseSchema.parse({
      ok: true,
      items: rows.map((row) => ({
        id: row.id,
        eventId: row.eventId,
        status: row.status,
        attemptCount: row.attemptCount,
        dispatchAttempt: row.dispatchAttempt,
        lastError: row.lastError,
        lastStatusCode: row.lastStatusCode,
        deliveredAt: row.deliveredAt,
        hubStatus: row.hubStatus,
        hubStatusReason: row.hubStatusReason,
        hubUpdatedAt: row.hubUpdatedAt,
      })),
    });
    return { ok: true, items: payload.items };
  } catch (err) {
    return {
      ok: false,
      items: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function applyMailEventStatus(
  runtime: MailCollectorRuntime,
  callback: MailEventStatusCallback,
): { ok: true; outcome: 'applied' | 'duplicate' | 'stale' | 'unknown' } {
  const outcome = applyHubStatus(runtime.db, callback, runtime.now());
  if (outcome === 'applied') {
    runtime.logger.debug('outbox', 'Applied Hub status callback', {
      eventId: callback.eventId,
      attempt: callback.attempt,
      status: callback.status,
    });
  }
  return { ok: true, outcome };
}

export const INTERNAL_MAIL_SOURCE_KEY_VALUE = INTERNAL_MAIL_SOURCE_KEY;
