import type { GatewayDeliveryStatusItem } from '@mg/shared';
import { isAuditFilterStatus, type AuditRoutingStage, type AuditStatus } from './types';

export const MESSAGE_OUTCOMES = [
  'collected_only',
  'ignored',
  'dispatched',
  'delivered',
  'partial_delivered',
  'retrying',
  'failed',
  'result_unavailable',
] as const;
export type MessageOutcome = (typeof MESSAGE_OUTCOMES)[number];

export interface MessageDeliveryOutcomeSummary {
  outcome: MessageOutcome;
  reason?: string;
  deliveredCount: number;
  failedCount: number;
  retryingCount: number;
  pendingCount: number;
  totalTargets: number;
}

export type OutcomeTarget = Pick<
  GatewayDeliveryStatusItem,
  'dispatchId' | 'eventId' | 'status' | 'lastErrorCode'
>;

export type GatewayDeliveryLookupOutcome<T extends OutcomeTarget = GatewayDeliveryStatusItem> =
  { ok: true; deliveries: T[] } | { ok: false; offline: boolean; error: string };

/**
 * Extracts all Gateway dispatch IDs recorded by routed outcomes. Deduped to keep batch lookup
 * queries bounded and deterministic.
 */
export function extractDispatchIds(routing: AuditRoutingStage): string[] {
  const ids = new Set<string>();
  for (const route of routing.routes) {
    if ((route.status === 'dispatched' || route.status === 'deduplicated') && route.dispatchId) {
      ids.add(route.dispatchId);
    }
  }
  return Array.from(ids);
}

/**
 * Unifies Hub audit status, routing route records, and live Gateway target delivery records into
 * the closed 8-state user-facing message outcome.
 *
 * Invariant: Hub `202` dispatch acceptance alone (`pending` / `processing` in Gateway) always maps
 * to `dispatched`, never `delivered`. Missing Gateway records on dispatched events report
 * `result_unavailable` unless the dispatch itself reported zero active bindings.
 */
export function deriveMessageOutcome(
  auditStatus: AuditStatus,
  routing: AuditRoutingStage,
  gatewayResult: GatewayDeliveryLookupOutcome<OutcomeTarget>,
  eventId?: string,
): MessageDeliveryOutcomeSummary {
  const zeroSummary = (
    outcome: MessageOutcome,
    reason?: string,
  ): MessageDeliveryOutcomeSummary => ({
    outcome,
    ...(reason ? { reason } : {}),
    deliveredCount: 0,
    failedCount: 0,
    retryingCount: 0,
    pendingCount: 0,
    totalTargets: 0,
  });

  if (auditStatus === 'unrouted') {
    return zeroSummary('collected_only');
  }
  if (isAuditFilterStatus(auditStatus)) {
    return zeroSummary('ignored', routing.suppressionReason ?? auditStatus);
  }
  if (auditStatus === 'suppressed') {
    return zeroSummary('ignored', routing.suppressionReason ?? 'suppressed');
  }
  if (auditStatus === 'deduplicated') {
    return zeroSummary('ignored', 'mail_duplicate');
  }
  if (auditStatus === 'dropped') {
    const reason = routing.routes.find((r) => r.reason)?.reason ?? 'dropped';
    return zeroSummary('ignored', reason);
  }
  if (auditStatus === 'dispatch_failed') {
    const reason =
      routing.routes.find((r) => r.status === 'failed' && r.reason)?.reason ?? 'dispatch_failed';
    const failedRoutes = routing.routes.filter((r) => r.status === 'failed').length;
    return {
      outcome: 'failed',
      reason,
      deliveredCount: 0,
      failedCount: Math.max(failedRoutes, 1),
      retryingCount: 0,
      pendingCount: 0,
      totalTargets: Math.max(failedRoutes, 1),
    };
  }

  // auditStatus === 'dispatched'
  const failedHubRoutes = routing.routes.filter((r) => r.status === 'failed');
  const activeHubRoutes = routing.routes.filter(
    (r) => r.status === 'dispatched' || r.status === 'deduplicated',
  );
  if (!gatewayResult.ok) {
    return zeroSummary(
      'result_unavailable',
      gatewayResult.offline ? 'gateway_offline' : 'gateway_lookup_failed',
    );
  }

  const dispatchIds = new Set(extractDispatchIds(routing));
  const matched =
    dispatchIds.size > 0
      ? gatewayResult.deliveries.filter((item) => dispatchIds.has(item.dispatchId))
      : eventId
        ? gatewayResult.deliveries.filter((item) => item.eventId === eventId)
        : [];

  if (matched.length === 0) {
    const totalAccepted = activeHubRoutes.reduce(
      (sum, r) => sum + (r.acceptedCount ?? 0) + (r.deduplicatedCount ?? 0),
      0,
    );
    if (
      activeHubRoutes.length > 0 &&
      totalAccepted === 0 &&
      activeHubRoutes.some((r) => r.acceptedCount === 0)
    ) {
      return {
        outcome: 'failed',
        reason: 'no_active_bindings',
        deliveredCount: 0,
        failedCount: Math.max(failedHubRoutes.length, 1),
        retryingCount: 0,
        pendingCount: 0,
        totalTargets: Math.max(failedHubRoutes.length, 1),
      };
    }
    return zeroSummary('result_unavailable', 'gateway_records_missing');
  }

  let deliveredCount = 0;
  let retryingCount = 0;
  let pendingCount = 0;
  let deadLetterCount = 0;
  for (const job of matched) {
    if (job.status === 'delivered') deliveredCount += 1;
    else if (job.status === 'retrying') retryingCount += 1;
    else if (job.status === 'pending' || job.status === 'processing') pendingCount += 1;
    else deadLetterCount += 1;
  }
  const failedCount = deadLetterCount + failedHubRoutes.length;
  const totalTargets = matched.length + failedHubRoutes.length;

  let outcome: MessageOutcome;
  let reason: string | undefined;
  if (retryingCount > 0) {
    outcome = 'retrying';
  } else if (pendingCount > 0) {
    // Gateway still holds queued/in-flight jobs: report dispatched until final terminal state.
    outcome = 'dispatched';
  } else if (deliveredCount === matched.length && failedHubRoutes.length === 0) {
    outcome = 'delivered';
  } else if (deliveredCount > 0 && failedCount > 0) {
    outcome = 'partial_delivered';
  } else {
    outcome = 'failed';
    reason =
      matched.find((j) => j.lastErrorCode)?.lastErrorCode ??
      failedHubRoutes.find((r) => r.reason)?.reason ??
      'delivery_failed';
  }

  return {
    outcome,
    ...(reason ? { reason } : {}),
    deliveredCount,
    failedCount,
    retryingCount,
    pendingCount,
    totalTargets,
  };
}
