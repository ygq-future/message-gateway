import { createHash, randomUUID } from 'node:crypto';
import {
  BodyTooLargeError,
  CANONICAL_EVENT_SCHEMA_VERSION,
  DEFAULT_HMAC_TOLERANCE_SECONDS,
  DEFAULT_WEBHOOK_MAX_BODY_BYTES,
  canonicalEventSchema,
  readBodyWithLimit,
  resolveClientIp,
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

    const clientIp = resolveClientIp(c.req.raw, runtime.trustedProxyIps);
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

    let rawBody: Buffer;
    try {
      rawBody = await readBodyWithLimit(
        c.req.raw,
        runtime.webhookMaxBodyBytes ?? DEFAULT_WEBHOOK_MAX_BODY_BYTES,
      );
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        return c.json({ ok: false, error: 'Payload Too Large' }, 413);
      }
      throw err;
    }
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

    // Guard timestamped HMAC requests against intra-window replays even if dedupWindowSeconds is 0
    // or a custom dedupHeaderName is excluded from the signature payload.
    let hmacReplayKey: string | null = null;
    let hmacClaimAccepted = false;
    if (
      source.auth.type === 'hmac' &&
      (source.auth.payloadMode === 'raw-body+ts' || source.auth.requireTimestamp)
    ) {
      const sigHeader = source.auth.signatureHeader.toLowerCase();
      const rawSig =
        c.req.raw.headers.get(sigHeader) ??
        (source.auth.signatureQueryParam ? query.get(source.auth.signatureQueryParam) : null) ??
        '';
      const digest = createHash('sha256').update(rawSig).update('\0').update(rawBody).digest('hex');
      hmacReplayKey = `hmac-replay:${digest}`;
      const replayWindow = Math.max(
        source.auth.timestampToleranceSeconds ?? DEFAULT_HMAC_TOLERANCE_SECONDS,
        source.dedupWindowSeconds,
        1,
      );
      const replayClaim = claimDedupKey(runtime.db, {
        scope: source.key,
        key: hmacReplayKey,
        windowSeconds: replayWindow,
        nowMs: runtime.now(),
      });
      if (replayClaim.status === 'deduplicated') {
        runtime.logger.warn('ingress', 'Rejected replayed HMAC webhook request', {
          sourceKey: source.key,
          clientIp,
        });
        return c.json({ ok: false, error: 'Unauthorized' }, 401);
      }
      hmacClaimAccepted = true;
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
      if (hmacClaimAccepted && hmacReplayKey) {
        releaseDedupKey(runtime.db, source.key, hmacReplayKey);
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
