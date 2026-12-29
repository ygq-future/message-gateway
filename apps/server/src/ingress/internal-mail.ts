import {
  canonicalEventSchema,
  type MailHubFinalStatus,
  type MailHubOutcome,
  type MailHubRouteSummary,
} from '@mg/shared';
import { MAIL_ROUTE_REASON_MAX_CHARS } from '@mg/shared/contracts';
import { desc, eq } from 'drizzle-orm';
import {
  isAuditFilterStatus,
  type AuditRouteOutcome,
  type AuditRoutingStage,
  type AuditStatus,
} from '../audit/types';
import { eventAudits } from '../db/schema';
import type { WebhookHubRuntime } from '../runtime';
import { claimDedupKey, releaseDedupKey } from './dedup';
import type { MailDeduplicator } from './mail-dedup';

export const INTERNAL_EVENT_DEDUP_WINDOW_SECONDS = 300;

export interface InternalMailIngestInput {
  rawBody: Buffer | string;
  generation: number;
  enqueuedAt?: string;
}

function recoverExistingAuditOutcome(
  runtime: WebhookHubRuntime,
  eventId: string,
): MailHubOutcome | null {
  const existing = runtime.db.db
    .select({
      id: eventAudits.id,
      status: eventAudits.status,
      stageRoutingJson: eventAudits.stageRoutingJson,
      createdAt: eventAudits.createdAt,
    })
    .from(eventAudits)
    .where(eq(eventAudits.eventId, eventId))
    .orderBy(desc(eventAudits.createdAt), desc(eventAudits.id))
    .limit(1)
    .get();
  if (!existing) return null;

  let routes: MailHubRouteSummary[] = [];
  let suppressionReason: string | undefined;
  try {
    const routing = JSON.parse(existing.stageRoutingJson) as Partial<AuditRoutingStage>;
    if (Array.isArray(routing.routes)) {
      routes = toRouteSummaries(routing.routes);
    }
    if (typeof routing.suppressionReason === 'string') {
      suppressionReason = routing.suppressionReason;
    }
  } catch {
    // Keep empty routes if historical JSON is unreadable.
  }

  const resolved = resolveHubStatus(existing.status as AuditStatus, routes, suppressionReason);
  return {
    status: resolved.status,
    ...(resolved.reason ? { reason: resolved.reason.slice(0, MAIL_ROUTE_REASON_MAX_CHARS) } : {}),
    auditId: existing.id,
    routes,
    processedAt: new Date(existing.createdAt).toISOString(),
  };
}

export type InternalMailIngestResult =
  | { ok: true; status: 'accepted' | 'deduplicated'; hubOutcome?: MailHubOutcome }
  | { ok: false; retryable: boolean; error: string };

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
    return { ok: false, retryable: false, error: 'Invalid JSON request body' };
  }

  const parsed = canonicalEventSchema.safeParse(parsedJson);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    return {
      ok: false,
      retryable: false,
      error: detail
        ? `Invalid CanonicalEvent payload: ${detail}`
        : 'Invalid CanonicalEvent payload',
    };
  }

  const event = parsed.data;
  const generation = input.generation;
  const scope = `internal:${event.sourceKey}`;
  const nowMs = runtime.now();

  const claimKey = `${event.idempotencyKey}#${generation}`;
  const claim = claimDedupKey(runtime.db, {
    scope,
    key: claimKey,
    windowSeconds: INTERNAL_EVENT_DEDUP_WINDOW_SECONDS,
    nowMs,
  });

  if (claim.status === 'deduplicated') {
    if (runtime.hasCustomEventSink) {
      return { ok: true, status: 'deduplicated' };
    }
    const existingOutcome = recoverExistingAuditOutcome(runtime, event.eventId);
    if (existingOutcome) {
      return { ok: true, status: 'deduplicated', hubOutcome: existingOutcome };
    }
    // No audit row exists for this event, which means the previous attempt exited uncleanly
    // after claiming the dedup key. Reclaim the orphaned key so the email is not silently lost.
    releaseDedupKey(runtime.db, scope, claimKey);
    const reclaimed = claimDedupKey(runtime.db, {
      scope,
      key: claimKey,
      windowSeconds: INTERNAL_EVENT_DEDUP_WINDOW_SECONDS,
      nowMs,
    });
    if (reclaimed.status === 'deduplicated') {
      const recovered = recoverExistingAuditOutcome(runtime, event.eventId);
      if (recovered) return { ok: true, status: 'deduplicated', hubOutcome: recovered };
      return { ok: false, retryable: true, error: 'Internal dedup claim contention' };
    }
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
          contentType: 'application/json',
          headers: {},
          ...(input.enqueuedAt ? { outboxEnqueuedAt: input.enqueuedAt } : {}),
        };
        if (runtime.hasCustomEventSink) {
          await runtime.emitEvent(event, context);
          return;
        }
        const result = await runtime.processEvent(event, context);
        const routes = toRouteSummaries(result.routes);
        const resolved = resolveHubStatus(result.status, routes, result.suppressionReason);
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
      ok: true,
      status,
      ...(hubOutcome ? { hubOutcome } : {}),
    };
  } catch (err) {
    releaseDedupKey(runtime.db, scope, claimKey);
    runtime.logger.error('internal', 'Internal event processing failed', {
      sourceKey: event.sourceKey,
      eventId: event.eventId,
      error: err,
    });
    return { ok: false, retryable: true, error: 'Event processing failed' };
  }
}
