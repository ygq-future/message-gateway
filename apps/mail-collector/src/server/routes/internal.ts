import { mailboxListResponseSchema, type MailboxSummary } from '@mg/shared';
import { asc } from 'drizzle-orm';
import { parseFoldersJson } from '../accounts';
import { mailAccounts, type MailCollectorDbHandle, type MailAccountRow } from '../db';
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
