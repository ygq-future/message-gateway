import {
  createPeerAuthMiddleware,
  mailEventStatusCallbackSchema,
  mailEventStatusResponseSchema,
  mailOutboxLookupResponseSchema,
  mailboxListResponseSchema,
} from '@mg/shared';
import { asc, desc, inArray } from 'drizzle-orm';
import type { Hono } from 'hono';
import { parseFoldersJson } from '../accounts';
import { mailAccounts, pushOutbox, type MailCollectorDbHandle, type MailAccountRow } from '../db';
import { applyHubStatus } from '../outbox/status';
import { MAIL_PROVIDER_PRESETS } from '../presets';
import type { MailCollectorRuntime } from '../runtime';
import {
  handleCreateAccount,
  handleDeleteAccount,
  handleDraftProbe,
  handlePollAccount,
  handleStoredProbe,
  handleUpdateAccount,
} from './account-handlers';

/** Converts a stored account into the mailbox contract consumed by Webhook Hub. */
export function toMailboxSummary(row: MailAccountRow) {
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

export function registerInternalRoutes(app: Hono, runtime: MailCollectorRuntime): void {
  const requireBearer = createPeerAuthMiddleware({
    localToken: () => runtime.secrets.internalApiToken,
    expectedPeerIds: 'webhook-hub',
    realm: 'mail-collector-internal',
  });

  app.use('/internal/v1/*', requireBearer);

  app.get('/internal/v1/presets', (c) => {
    return c.json({ ok: true, presets: MAIL_PROVIDER_PRESETS }, 200);
  });

  app.get('/internal/v1/mailboxes', (c) => {
    const payload = mailboxListResponseSchema.parse({
      ok: true,
      mailboxes: listMailboxSummaries(runtime.db),
    });
    return c.json(payload, 200);
  });

  app.post('/internal/v1/mailboxes/probe', (c) => handleDraftProbe(c, runtime));
  app.post('/internal/v1/mailboxes', (c) => handleCreateAccount(c, runtime));
  app.patch('/internal/v1/mailboxes/:id', (c) =>
    handleUpdateAccount(c, runtime, c.req.param('id')),
  );
  app.delete('/internal/v1/mailboxes/:id', (c) =>
    handleDeleteAccount(c, runtime, c.req.param('id')),
  );
  app.post('/internal/v1/mailboxes/:id/probe', (c) =>
    handleStoredProbe(c, runtime, c.req.param('id')),
  );
  app.post('/internal/v1/mailboxes/:id/poll', (c) =>
    handlePollAccount(c, runtime, c.req.param('id')),
  );

  app.get('/internal/v1/outbox', (c) => {
    const eventIds = (c.req.query('eventIds') ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    if (eventIds.length === 0) {
      return c.json(mailOutboxLookupResponseSchema.parse({ ok: true, items: [] }), 200);
    }
    const rows = runtime.db.db
      .select()
      .from(pushOutbox)
      .where(inArray(pushOutbox.eventId, eventIds))
      .orderBy(desc(pushOutbox.createdAt))
      .limit(100)
      .all();
    return c.json(
      mailOutboxLookupResponseSchema.parse({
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
      }),
      200,
    );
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
