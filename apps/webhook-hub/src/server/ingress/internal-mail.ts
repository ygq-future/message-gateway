import { canonicalEventSchema, eventIngestAcceptedResponseSchema } from '@mg/shared';
import type { WebhookHubRuntime } from '../runtime';
import { claimDedupKey, releaseDedupKey } from './dedup';
import type { MailDeduplicator } from './mail-dedup';

export const INTERNAL_EVENT_DEDUP_WINDOW_SECONDS = 300;

export interface InternalMailIngestInput {
  rawBody: Buffer | string;
  contentType: string | null;
  headers: Record<string, string>;
  generation: number;
}

export interface InternalMailIngestResult {
  status: number;
  body: unknown;
}

/**
 * In-process internal-mail ingestion: validate → deduplicate → persist → ACK. The terminal outcome
 * is posted back to Mail via the in-process callback port.
 */
export async function ingestInternalMail(
  runtime: WebhookHubRuntime,
  input: InternalMailIngestInput,
  processMail: MailDeduplicator,
): Promise<InternalMailIngestResult> {
  const rawBody = typeof input.rawBody === 'string' ? Buffer.from(input.rawBody) : input.rawBody;

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return { status: 400, body: { ok: false, error: 'Invalid JSON request body' } };
  }

  const parsed = canonicalEventSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        ok: false,
        error: 'Invalid CanonicalEvent payload',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    };
  }

  const event = parsed.data;
  const generation = input.generation;
  const scope = `internal:${event.sourceKey}`;
  const nowMs = runtime.now();
  const headers = input.headers;
  const contentType = input.contentType;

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
      return {
        status: 200,
        body: eventIngestAcceptedResponseSchema.parse({
          ok: true,
          eventId: event.eventId,
          idempotencyKey: event.idempotencyKey,
          status: 'deduplicated',
          callbackPending: false,
        }),
      };
    }
    if (existing) {
      if (existing.status === 'done') runtime.mailQueue.rearmCallback(existing.id);
      return {
        status: 200,
        body: eventIngestAcceptedResponseSchema.parse({
          ok: true,
          eventId: event.eventId,
          idempotencyKey: event.idempotencyKey,
          status: 'deduplicated',
          callbackPending: true,
          jobId: existing.id,
        }),
      };
    }
    releaseDedupKey(runtime.db, scope, claimKey);
  }

  if (runtime.inlineInternalMail) {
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
      return {
        status: status === 'accepted' ? 202 : 200,
        body: eventIngestAcceptedResponseSchema.parse({
          ok: true,
          eventId: event.eventId,
          idempotencyKey: event.idempotencyKey,
          status,
          callbackPending: false,
        }),
      };
    } catch (err) {
      releaseDedupKey(runtime.db, scope, claimKey);
      runtime.logger.error('internal', 'Internal event sink failed', {
        sourceKey: event.sourceKey,
        eventId: event.eventId,
        error: err,
      });
      return { status: 500, body: { ok: false, error: 'Event processing failed' } };
    }
  }

  let jobId: string | undefined;
  let status: 'accepted' | 'deduplicated';
  try {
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
    return { status: 500, body: { ok: false, error: 'Event could not be queued' } };
  }

  return {
    status: status === 'accepted' ? 202 : 200,
    body: eventIngestAcceptedResponseSchema.parse({
      ok: true,
      eventId: event.eventId,
      idempotencyKey: event.idempotencyKey,
      status,
      callbackPending: true,
      ...(jobId ? { jobId } : {}),
    }),
  };
}
