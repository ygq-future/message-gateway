import {
  MAIL_DISPATCH_GENERATION_HEADER,
  canonicalEventSchema,
  createPeerAuthMiddleware,
  eventIngestAcceptedResponseSchema,
} from '@mg/shared';
import type { Hono } from 'hono';
import type { WebhookHubRuntime } from '../runtime';
import { claimDedupKey, releaseDedupKey } from '../ingress/dedup';
import { createMailDeduplicator } from '../ingress/mail-dedup';
import { parseDispatchGeneration } from '../mail-queue/callback';

export const INTERNAL_EVENT_DEDUP_WINDOW_SECONDS = 300;

export function registerInternalRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  const processMail = createMailDeduplicator(runtime.db, runtime.now);
  const requireBearer = createPeerAuthMiddleware({
    localToken: () => runtime.secrets.internalApiToken,
    expectedPeerIds: 'mail-collector',
    realm: 'webhook-hub-internal',
  });

  app.use('/internal/v1/*', requireBearer);

  /**
   * Internal mail ingestion: validate → deduplicate → persist → `202`.
   *
   * Processing runs in the durable `mail_jobs` queue, so a slow AI provider can never time out the
   * Mail Collector's transport retry. The terminal outcome is posted back to Mail, and the
   * response advertises `callbackPending` so a sender knows to wait for it.
   */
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
    const generation = parseDispatchGeneration(c.req.header(MAIL_DISPATCH_GENERATION_HEADER));
    const scope = `internal:${event.sourceKey}`;
    const nowMs = runtime.now();
    const headers = Object.fromEntries(c.req.raw.headers);
    const contentType = c.req.header('content-type') ?? null;

    // The generation is part of the transport identity: a replay is a new dispatch, while a retry
    // of the same generation stays deduplicated.
    const claimKey = `${event.idempotencyKey}#${generation}`;
    const existing = runtime.mailQueue.findJob(event.eventId, generation);

    const claim = claimDedupKey(runtime.db, {
      scope,
      key: claimKey,
      windowSeconds: INTERNAL_EVENT_DEDUP_WINDOW_SECONDS,
      nowMs,
    });

    if (claim.status === 'deduplicated') {
      if (runtime.inlineInternalMail) {
        // Sink-only runtime: the claim *is* the dedup record, and no callback exists to re-arm.
        return c.json(
          eventIngestAcceptedResponseSchema.parse({
            ok: true,
            eventId: event.eventId,
            idempotencyKey: event.idempotencyKey,
            status: 'deduplicated',
            callbackPending: false,
          }),
          200,
        );
      }
      if (existing) {
        // Already queued or processed. Re-arming a delivered callback is safe: Mail keeps the
        // newest generation and ignores replays, so a lost callback stays recoverable.
        if (existing.status === 'done') runtime.mailQueue.rearmCallback(existing.id);
        return c.json(
          eventIngestAcceptedResponseSchema.parse({
            ok: true,
            eventId: event.eventId,
            idempotencyKey: event.idempotencyKey,
            status: 'deduplicated',
            callbackPending: true,
            jobId: existing.id,
          }),
          200,
        );
      }
      // The claim survived a crash between claiming and persisting. Treating it as a duplicate
      // would ACK an event that no job will ever process, so the stale claim is dropped and the
      // request is accepted normally.
      releaseDedupKey(runtime.db, scope, claimKey);
    }

    if (runtime.inlineInternalMail) {
      // A sink-only runtime has nothing durable to queue: the sink *is* the pipeline, so it runs
      // inline and no status callback is promised (there is no routing outcome to report).
      try {
        const status = await processMail(
          event,
          () =>
            runtime.emitEvent(event, {
              origin: 'internal',
              sourceKey: event.sourceKey,
              receivedAt: event.receivedAt,
              dedupKey: event.idempotencyKey,
              rawBody,
              contentType,
              headers,
            }),
          { generation },
        );
        return c.json(
          eventIngestAcceptedResponseSchema.parse({
            ok: true,
            eventId: event.eventId,
            idempotencyKey: event.idempotencyKey,
            status,
            callbackPending: false,
          }),
          status === 'accepted' ? 202 : 200,
        );
      } catch (err) {
        releaseDedupKey(runtime.db, scope, claimKey);
        runtime.logger.error('internal', 'Internal event sink failed', {
          sourceKey: event.sourceKey,
          eventId: event.eventId,
          error: err,
        });
        return c.json({ ok: false, error: 'Event processing failed' }, 500);
      }
    }

    let jobId: string | undefined;
    let status: 'accepted' | 'deduplicated';
    try {
      // The deduplicator's emit callback is where the row is committed, so a duplicate mail body
      // short-circuits before any pipeline work happens.
      status = await processMail(
        event,
        () => {
          const { job } = runtime.mailQueue.enqueue({
            event,
            attempt: generation,
            receivedAt: event.receivedAt,
            contentType,
            headers,
            nowMs,
          });
          jobId = job.id;
          runtime.mailQueue.kick();
          return Promise.resolve();
        },
        { generation },
      );

      if (status === 'deduplicated' && jobId === undefined) {
        // A body duplicate still owes Mail a terminal status, so it is persisted as an already
        // finished job whose callback reports `deduplicated`.
        const { job } = runtime.mailQueue.enqueueTerminal({
          event,
          attempt: generation,
          receivedAt: event.receivedAt,
          status: 'deduplicated',
          reason: 'duplicate_mail_body',
          nowMs,
        });
        jobId = job.id;
        runtime.mailQueue.kick();
      }
    } catch (err) {
      releaseDedupKey(runtime.db, scope, claimKey);
      runtime.logger.error('internal', 'Internal mail event could not be queued', {
        sourceKey: event.sourceKey,
        eventId: event.eventId,
        error: err,
      });
      return c.json({ ok: false, error: 'Event could not be queued' }, 500);
    }

    return c.json(
      eventIngestAcceptedResponseSchema.parse({
        ok: true,
        eventId: event.eventId,
        idempotencyKey: event.idempotencyKey,
        status,
        callbackPending: true,
        ...(jobId ? { jobId } : {}),
      }),
      status === 'accepted' ? 202 : 200,
    );
  });
}
