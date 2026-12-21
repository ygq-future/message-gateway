import {
  canonicalEventSchema,
  eventIngestAcceptedResponseSchema,
  type MailHubFinalStatus,
  type MailHubOutcome,
  type MailHubRouteSummary,
} from '@mg/shared';
import { MAIL_ROUTE_REASON_MAX_CHARS } from '@mg/shared/contracts';
import { findEventAudit } from '../audit/store';
import { isAuditFilterStatus, type AuditRouteOutcome, type AuditStatus } from '../audit/types';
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
 * Maps an audit outcome onto the terminal Hub status stored on `push_outbox`.
 *
 * `dispatched` means every matched route was accepted by the Chat Gateway delivery queue; mixed
 * outcomes become `partial` so a half-failed event is never reported as success.
 */
export function resolveHubStatus(
  auditStatus: AuditStatus,
  routes: readonly MailHubRouteSummary[],
  suppressionReason = 'ai_should_notify_false',
): { status: MailHubFinalStatus; reason: string | null } {
  if (auditStatus === 'suppressed') return { status: 'suppressed', reason: suppressionReason };
  if (isAuditFilterStatus(auditStatus)) return { status: 'suppressed', reason: auditStatus };
  if (auditStatus === 'deduplicated')
    return { status: 'deduplicated', reason: 'duplicate_mail_body' };
  if (auditStatus === 'unrouted') return { status: 'unrouted', reason: 'no_routing_rule_matched' };
  if (auditStatus === 'dropped') {
    const reason =
      routes.find((route) => route.status === 'dropped' && route.reason)?.reason ??
      'dropped_by_rule';
    return { status: 'suppressed', reason };
  }

  const failed = routes.filter((route) => route.status === 'failed');
  const accepted = routes.filter(
    (route) => route.status === 'dispatched' || route.status === 'deduplicated',
  );
  if (failed.length > 0 && accepted.length > 0) {
    return {
      status: 'partial',
      reason: `${accepted.length} of ${routes.length} routes queued; ${failed.length} failed`,
    };
  }
  if (failed.length > 0) {
    return { status: 'failed', reason: failed[0]?.reason ?? 'all_routes_failed' };
  }
  if (auditStatus === 'dispatch_failed') return { status: 'failed', reason: 'dispatch_failed' };
  if (accepted.length === 0) {
    return { status: 'unrouted', reason: 'no_deliverable_route' };
  }
  return { status: 'dispatched', reason: null };
}

function toRouteSummaries(routes: readonly AuditRouteOutcome[]): MailHubRouteSummary[] {
  return routes.map((route) => ({
    channelAlias: route.channelAlias,
    status: route.status,
    acceptedCount: route.acceptedCount ?? 0,
    ...(route.reason ? { reason: route.reason.slice(0, MAIL_ROUTE_REASON_MAX_CHARS) } : {}),
  }));
}

/**
 * In-process internal-mail ingestion: validate → deduplicate → run pipeline → return terminal
 * Hub outcome directly to the durable `push_outbox` worker.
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
  const claim = claimDedupKey(runtime.db, {
    scope,
    key: claimKey,
    windowSeconds: INTERNAL_EVENT_DEDUP_WINDOW_SECONDS,
    nowMs,
  });

  if (claim.status === 'deduplicated') {
    return {
      status: 200,
      body: eventIngestAcceptedResponseSchema.parse({
        ok: true,
        eventId: event.eventId,
        idempotencyKey: event.idempotencyKey,
        status: 'deduplicated',
      }),
    };
  }

  let hubOutcome: MailHubOutcome | undefined;
  try {
    const status = await processMail(
      event,
      async () => {
        const context = {
          origin: 'internal' as const,
          sourceKey: event.sourceKey,
          receivedAt: event.receivedAt,
          dedupKey: event.idempotencyKey,
          rawBody,
          contentType,
          headers,
        };
        if (runtime.hasCustomEventSink) {
          await runtime.emitEvent(event, context);
          return;
        }
        const result = await runtime.processEvent(event, context);
        const audit = findEventAudit(runtime.db, result.auditId);
        const routes = toRouteSummaries(audit?.routing.routes ?? []);
        const resolved = resolveHubStatus(
          audit?.status ?? result.status,
          routes,
          audit?.routing.suppressionReason,
        );
        hubOutcome = {
          status: resolved.status,
          ...(resolved.reason
            ? { reason: resolved.reason.slice(0, MAIL_ROUTE_REASON_MAX_CHARS) }
            : {}),
          auditId: result.auditId,
          routes,
          processedAt: new Date(runtime.now()).toISOString(),
        };
      },
      { generation },
    );

    if (status === 'deduplicated' && !hubOutcome) {
      hubOutcome = {
        status: 'deduplicated',
        reason: 'duplicate_mail_body',
        routes: [],
        processedAt: new Date(runtime.now()).toISOString(),
      };
    }

    return {
      status: status === 'accepted' ? 202 : 200,
      body: eventIngestAcceptedResponseSchema.parse({
        ok: true,
        eventId: event.eventId,
        idempotencyKey: event.idempotencyKey,
        status,
        ...(hubOutcome ? { hubOutcome } : {}),
      }),
    };
  } catch (err) {
    releaseDedupKey(runtime.db, scope, claimKey);
    runtime.logger.error('internal', 'Internal event processing failed', {
      sourceKey: event.sourceKey,
      eventId: event.eventId,
      error: err,
    });
    return { status: 500, body: { ok: false, error: 'Event processing failed' } };
  }
}
