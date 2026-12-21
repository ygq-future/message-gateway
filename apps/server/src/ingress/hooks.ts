import { createHash, randomUUID } from 'node:crypto';
import {
  CANONICAL_EVENT_SCHEMA_VERSION,
  canonicalEventSchema,
  type CanonicalEvent,
} from '@mg/shared';
import type { Context } from 'hono';
import { adaptInboundEvent, AdapterError, type NormalizedEvent } from '../adapters';
import { decryptSourceSecret, findSourceByKey } from '../sources/repository';
import type { SourceConfig } from '../sources/config';
import type { WebhookHubRuntime } from '../runtime';
import { authenticateSource } from './auth';
import { claimDedupKey, releaseDedupKey } from './dedup';
import { FixedWindowRateLimiter } from './rate-limiter';

function resolveClientIp(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (forwarded) return forwarded;
  return headers.get('x-real-ip')?.trim() || headers.get('cf-connecting-ip')?.trim() || 'unknown';
}

function resolveDedupKey(
  source: SourceConfig,
  normalized: NormalizedEvent,
  headers: Headers,
): string {
  if (source.dedupHeaderName) {
    const headerValue = headers.get(source.dedupHeaderName)?.trim();
    if (headerValue) return `header:${headerValue}`;
  }
  if (normalized.idempotencyKey) {
    return `idempotency:${normalized.idempotencyKey}`;
  }

  const sender = normalized.sender;
  const material = [
    source.key,
    sender.name ?? '',
    sender.address ?? '',
    sender.platformId ?? '',
    normalized.title,
    normalized.content,
  ].join('\n');
  return `fingerprint:${createHash('sha256').update(material, 'utf8').digest('hex')}`;
}

function respondWithReply(source: SourceConfig): Response {
  const reply = source.reply;
  const headers = new Headers(reply.headers);
  if (reply.bodyType === 'text') {
    headers.set('content-type', 'text/plain; charset=utf-8');
    const textBody = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? '');
    return new Response(textBody, { status: reply.status, headers });
  }
  headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(reply.body ?? null), { status: reply.status, headers });
}

function buildCanonicalEvent(
  normalized: NormalizedEvent,
  source: SourceConfig,
  dedupKey: string,
  receivedAt: string,
): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: CANONICAL_EVENT_SCHEMA_VERSION,
    eventId: normalized.eventId ?? randomUUID(),
    idempotencyKey: normalized.idempotencyKey ?? `${source.key}:${dedupKey}`,
    sourceType: normalized.sourceType,
    sourceKey: source.key,
    occurredAt: normalized.occurredAt,
    receivedAt,
    sender: normalized.sender,
    title: normalized.title,
    content: normalized.content,
    tags: normalized.tags,
    metadata: normalized.metadata,
  });
}

/**
 * Public `ALL /hooks/:sourceKey` pipeline: rate limit → auth → reply/pipeline → adapter → dedup → sink.
 */
export function createWebhookHookHandler(runtime: WebhookHubRuntime) {
  const limiter = new FixedWindowRateLimiter();

  return async (c: Context): Promise<Response> => {
    const sourceKey = c.req.param('sourceKey');
    if (!sourceKey) return c.json({ ok: false, error: 'Not Found' }, 404);

    const source = findSourceByKey(runtime.db, sourceKey);
    if (!source || !source.enabled) return c.json({ ok: false, error: 'Not Found' }, 404);

    const clientIp = resolveClientIp(c.req.raw.headers);
    const rate = limiter.check(
      `${source.key}:${clientIp}`,
      source.rateLimit.limit,
      source.rateLimit.windowSeconds,
      runtime.now(),
    );
    if (!rate.allowed) {
      c.header('Retry-After', String(rate.retryAfterSeconds));
      return c.json({ ok: false, error: 'Too Many Requests' }, 429);
    }

    const rawBody = Buffer.from(await c.req.arrayBuffer());
    const query = new URL(c.req.url).searchParams;

    let secret: string | null;
    try {
      secret = decryptSourceSecret(source, runtime.secrets.encryptKey);
    } catch (err) {
      runtime.logger.error('ingress', 'Failed to decrypt source auth secret', {
        sourceKey: source.key,
        error: err,
      });
      return c.json({ ok: false, error: 'Internal Server Error' }, 500);
    }

    const auth = authenticateSource(source.auth, secret, source.trustedInternal, {
      headers: c.req.raw.headers,
      query,
      rawBody,
      nowMs: runtime.now(),
    });
    if (!auth.ok) {
      runtime.logger.warn('ingress', 'Rejected inbound webhook authentication', {
        sourceKey: source.key,
        reason: auth.reason,
        clientIp,
      });
      return c.json({ ok: false, error: 'Unauthorized' }, 401);
    }

    if (source.mode === 'reply') {
      return respondWithReply(source);
    }

    let normalized: NormalizedEvent;
    try {
      normalized = adaptInboundEvent({
        source,
        rawBody,
        nowMs: runtime.now(),
      });
    } catch (err) {
      if (err instanceof AdapterError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }

    const dedupKey = resolveDedupKey(source, normalized, c.req.raw.headers);
    const receivedAt = new Date(runtime.now()).toISOString();
    const event = buildCanonicalEvent(normalized, source, dedupKey, receivedAt);

    const claim =
      source.dedupWindowSeconds > 0
        ? claimDedupKey(runtime.db, {
            scope: source.key,
            key: dedupKey,
            windowSeconds: source.dedupWindowSeconds,
            nowMs: runtime.now(),
          })
        : null;

    if (claim?.status === 'deduplicated') {
      return c.json(
        {
          ok: true,
          status: 'deduplicated',
          sourceKey: source.key,
          idempotencyKey: event.idempotencyKey,
        },
        200,
      );
    }

    try {
      await runtime.emitEvent(event, {
        origin: 'hook',
        sourceKey: source.key,
        sourceId: source.id,
        receivedAt,
        clientIp,
        dedupKey,
        rawBody,
        contentType: c.req.header('content-type') ?? null,
        headers: Object.fromEntries(c.req.raw.headers),
      });
    } catch (err) {
      if (claim?.status === 'accepted') {
        releaseDedupKey(runtime.db, source.key, dedupKey);
      }
      runtime.logger.error('ingress', 'Downstream event processing failed', {
        sourceKey: source.key,
        eventId: event.eventId,
        error: err,
      });
      return c.json({ ok: false, error: 'Event processing failed' }, 500);
    }

    runtime.logger.info('ingress', 'Accepted inbound webhook event', {
      sourceKey: source.key,
      eventId: event.eventId,
    });

    return c.json(
      {
        ok: true,
        status: 'accepted',
        sourceKey: source.key,
        eventId: event.eventId,
        idempotencyKey: event.idempotencyKey,
      },
      202,
    );
  };
}
