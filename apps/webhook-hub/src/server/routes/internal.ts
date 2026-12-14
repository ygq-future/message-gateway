import {
  canonicalEventSchema,
  createPeerAuthMiddleware,
  eventIngestResponseSchema,
} from '@mg/shared';
import type { Hono } from 'hono';
import type { WebhookHubRuntime } from '../runtime';
import { claimDedupKey, releaseDedupKey } from '../ingress/dedup';
import { createMailDeduplicator } from '../ingress/mail-dedup';

export const INTERNAL_EVENT_DEDUP_WINDOW_SECONDS = 300;

export function registerInternalRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  const processMail = createMailDeduplicator(runtime.db, runtime.now);
  const requireBearer = createPeerAuthMiddleware({
    localToken: () => runtime.secrets.internalApiToken,
    expectedPeerIds: 'mail-collector',
    realm: 'webhook-hub-internal',
  });

  app.use('/internal/v1/*', requireBearer);

  app.post('/internal/v1/events', async (c) => {
    const rawBody = Buffer.from(await c.req.arrayBuffer());

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = canonicalEventSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid CanonicalEvent payload',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
        400,
      );
    }

    const event = parsed.data;
    const scope = `internal:${event.sourceKey}`;
    const claim = claimDedupKey(runtime.db, {
      scope,
      key: event.idempotencyKey,
      windowSeconds: INTERNAL_EVENT_DEDUP_WINDOW_SECONDS,
      nowMs: runtime.now(),
    });

    if (claim.status === 'deduplicated') {
      return c.json(
        eventIngestResponseSchema.parse({
          ok: true,
          eventId: event.eventId,
          idempotencyKey: event.idempotencyKey,
          status: 'deduplicated',
        }),
        200,
      );
    }

    try {
      const status = await processMail(event, () =>
        runtime.emitEvent(event, {
          origin: 'internal',
          sourceKey: event.sourceKey,
          receivedAt: event.receivedAt,
          dedupKey: event.idempotencyKey,
          rawBody,
          contentType: c.req.header('content-type') ?? null,
          headers: Object.fromEntries(c.req.raw.headers),
        }),
      );
      if (status === 'deduplicated')
        return c.json(
          eventIngestResponseSchema.parse({
            ok: true,
            eventId: event.eventId,
            idempotencyKey: event.idempotencyKey,
            status,
          }),
          200,
        );
    } catch (err) {
      releaseDedupKey(runtime.db, scope, event.idempotencyKey);
      runtime.logger.error('internal', 'Downstream event processing failed', {
        sourceKey: event.sourceKey,
        eventId: event.eventId,
        error: err,
      });
      return c.json({ ok: false, error: 'Event processing failed' }, 500);
    }

    return c.json(
      eventIngestResponseSchema.parse({
        ok: true,
        eventId: event.eventId,
        idempotencyKey: event.idempotencyKey,
        status: 'accepted',
      }),
      202,
    );
  });
}
