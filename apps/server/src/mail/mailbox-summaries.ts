import { decryptStoredProxyUrl, redactProxyCredentials, type MailboxSummary } from '@mg/shared';
import { asc } from 'drizzle-orm';
import { mailAccountProxyAad, parseFoldersJson } from './accounts';
import { mailAccounts, type MailCollectorDbHandle, type MailAccountRow } from './db';

/** Converts a stored account into the mailbox contract consumed by Webhook Hub. */
export function toMailboxSummary(row: MailAccountRow, encryptKey?: string): MailboxSummary {
  const plainProxy = decryptStoredProxyUrl(row.proxyUrl, encryptKey, mailAccountProxyAad(row.id));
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
    proxyUrl: plainProxy ? redactProxyCredentials(plainProxy) : null,
    lastPolledAt: row.lastPolledAt,
    lastPollStatus: row.lastPollStatus,
    lastError: row.lastError,
    lastErrorCode: row.lastErrorCode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function listMailboxSummaries(handle: MailCollectorDbHandle, encryptKey?: string) {
  return handle.db
    .select()
    .from(mailAccounts)
    .orderBy(asc(mailAccounts.createdAt), asc(mailAccounts.id))
    .all()
    .map((row) => toMailboxSummary(row, encryptKey));
}
