import { createPeerAuthMiddleware, mailboxListResponseSchema } from '@mg/shared';
import { asc } from 'drizzle-orm';
import type { Hono } from 'hono';
import { parseFoldersJson } from '../accounts';
import { mailAccounts, type MailCollectorDbHandle, type MailAccountRow } from '../db';
import type { MailCollectorRuntime } from '../runtime';

/** Converts a stored account into the read-only mailbox contract consumed by Webhook Hub. */
export function toMailboxSummary(row: MailAccountRow) {
  return {
    id: row.id,
    name: row.name,
    emailAddress: row.emailAddress,
    providerPreset: row.providerPreset,
    enabled: row.enabled,
    folders: parseFoldersJson(row.foldersJson),
    pollIntervalSeconds: row.pollIntervalSeconds,
    lastPolledAt: row.lastPolledAt,
    lastPollStatus: row.lastPollStatus,
    lastError: row.lastError,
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

export function registerInternalRoutes(app: Hono, runtime: MailCollectorRuntime): void {
  const requireBearer = createPeerAuthMiddleware({
    localToken: () => runtime.secrets.internalApiToken,
    expectedPeerIds: 'webhook-hub',
    realm: 'mail-collector-internal',
  });

  app.use('/internal/v1/*', requireBearer);

  app.get('/internal/v1/mailboxes', (c) => {
    const payload = mailboxListResponseSchema.parse({
      ok: true,
      mailboxes: listMailboxSummaries(runtime.db),
    });
    return c.json(payload, 200);
  });
}
