import {
  createPeerAuthMiddleware,
  mailEventStatusCallbackSchema,
  mailEventStatusResponseSchema,
  mailboxListResponseSchema,
} from '@mg/shared';
import { asc } from 'drizzle-orm';
import type { Hono } from 'hono';
import { parseFoldersJson } from '../accounts';
import { mailAccounts, type MailCollectorDbHandle, type MailAccountRow } from '../db';
import { applyHubStatus } from '../outbox/status';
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

  /**
   * Hub → Mail final status callback.
   *
   * Every accepted callback answers `200` with an explicit outcome: `stale` and `unknown` are
   * normal (a late callback for a superseded generation, or a row purged by an operator), so the
   * Hub stops retrying instead of hammering Mail. Only a malformed body is a `400`.
   */
  app.post('/internal/v1/event-status', async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = mailEventStatusCallbackSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid mail status callback',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
        400,
      );
    }

    const outcome = applyHubStatus(runtime.db, parsed.data, runtime.now());
    if (outcome === 'applied') {
      runtime.logger.debug('outbox', 'Applied Hub status callback', {
        eventId: parsed.data.eventId,
        attempt: parsed.data.attempt,
        status: parsed.data.status,
      });
    }
    return c.json(mailEventStatusResponseSchema.parse({ ok: true, outcome }), 200);
  });
}
