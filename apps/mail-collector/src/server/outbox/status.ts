import type { MailEventStatusCallback } from '@mg/shared';
import { and, eq } from 'drizzle-orm';
import { pushOutbox, type MailCollectorDbHandle, type PushOutboxRow } from '../db';

/**
 * Hub outcome stored on `push_outbox.hub_status`.
 *
 * `processing` means the Hub durably queued the event and will call back; `legacy` means an older
 * Hub accepted it without callback support, so no further status will ever arrive. Both are
 * distinct from the transport `status` column, which only tracks Mail → Hub delivery.
 */
export const MAIL_HUB_STATUSES = [
  'processing',
  'dispatched',
  'partial',
  'suppressed',
  'deduplicated',
  'unrouted',
  'failed',
  'legacy',
] as const;
export type MailHubStatus = (typeof MAIL_HUB_STATUSES)[number];

/** Statuses that mean Hub processing did not (fully) succeed, so a manual replay is offered. */
const REPLAYABLE_HUB_STATUSES: Record<string, true> = {
  failed: true,
  partial: true,
  unrouted: true,
  suppressed: true,
  legacy: true,
};

export type StatusApplyOutcome = 'applied' | 'duplicate' | 'stale' | 'unknown';

/**
 * Applies a Hub status callback to the outbox row.
 *
 * Ordering is decided by the dispatch generation, never by arrival time: a callback for an older
 * generation is `stale`, and a replay of the generation already applied is `duplicate`. That keeps
 * a retried callback and a late callback for an abandoned attempt from overwriting a newer result.
 */
export function applyHubStatus(
  handle: MailCollectorDbHandle,
  callback: MailEventStatusCallback,
  nowMs: number,
): StatusApplyOutcome {
  return handle.client.transaction((): StatusApplyOutcome => {
    const row = handle.db
      .select()
      .from(pushOutbox)
      .where(
        and(
          eq(pushOutbox.eventId, callback.eventId),
          eq(pushOutbox.idempotencyKey, callback.idempotencyKey),
        ),
      )
      .get();
    if (!row) return 'unknown';

    const current = row.hubAttempt;
    if (callback.attempt < Math.max(row.dispatchAttempt, current ?? 0)) return 'stale';
    if (
      current === callback.attempt &&
      row.hubStatus === callback.status &&
      row.hubStatusReason === (callback.reason ?? null)
    ) {
      return 'duplicate';
    }
    // A callback for the same generation that is still `processing` locally is a legitimate
    // upgrade to the terminal status; anything with a smaller generation is already handled above.

    handle.db
      .update(pushOutbox)
      .set({
        hubStatus: callback.status,
        hubStatusReason: callback.reason ?? null,
        hubRoutesJson: JSON.stringify(callback.routes),
        hubUpdatedAt: new Date(nowMs).toISOString(),
        hubAttempt: callback.attempt,
        updatedAt: new Date(nowMs).toISOString(),
      })
      .where(eq(pushOutbox.id, row.id))
      .run();
    return 'applied';
  })();
}

/**
 * Records that the Hub accepted the event and a callback is expected.
 *
 * Guarded by `hub_attempt` so an ACK that arrives *after* a fast callback cannot downgrade a
 * terminal outcome back to `processing`: only a strictly newer generation may claim the row, and a
 * generation already holding a terminal status keeps it.
 */
export function markHubProcessing(
  handle: MailCollectorDbHandle,
  outboxId: string,
  attempt: number,
  nowMs: number,
): void {
  const nowIso = new Date(nowMs).toISOString();
  handle.client.transaction(() => {
    const row = handle.db.select().from(pushOutbox).where(eq(pushOutbox.id, outboxId)).get();
    if (!row) return;
    if (row.hubAttempt !== null && row.hubAttempt > attempt) return;
    if (row.hubAttempt === attempt && row.hubStatus !== null && row.hubStatus !== 'processing') {
      return;
    }
    handle.db
      .update(pushOutbox)
      .set({
        hubStatus: 'processing',
        hubStatusReason: null,
        hubAttempt: attempt,
        hubUpdatedAt: nowIso,
        updatedAt: nowIso,
      })
      .where(eq(pushOutbox.id, outboxId))
      .run();
  })();
}

/**
 * Records that an older Hub accepted the event without promising a callback, so the row never
 * looks like it is still waiting for a status that will never arrive.
 */
export function markHubLegacyAccepted(
  handle: MailCollectorDbHandle,
  outboxId: string,
  attempt: number,
  nowMs: number,
): void {
  const nowIso = new Date(nowMs).toISOString();
  handle.client.transaction(() => {
    const row = handle.db.select().from(pushOutbox).where(eq(pushOutbox.id, outboxId)).get();
    if (!row) return;
    // Same monotonic rule as `markHubProcessing`: never regress a terminal outcome.
    if (row.hubAttempt !== null && row.hubAttempt > attempt) return;
    if (row.hubAttempt === attempt && row.hubStatus !== null && row.hubStatus !== 'processing') {
      return;
    }
    handle.db
      .update(pushOutbox)
      .set({
        hubStatus: 'legacy',
        hubStatusReason: 'hub_without_status_callback',
        hubAttempt: attempt,
        hubUpdatedAt: nowIso,
        updatedAt: nowIso,
      })
      .where(eq(pushOutbox.id, outboxId))
      .run();
  })();
}

/**
 * Reserves the next dispatch generation *before* the HTTP request is sent.
 *
 * Reserving up front (rather than after the ACK) means a Hub callback that arrives before Mail has
 * finished reading the response still matches the row's generation. A transport retry reuses the
 * reserved generation, while a manual replay increments it.
 */
export function reserveDispatchAttempt(
  handle: MailCollectorDbHandle,
  outboxId: string,
  nowMs: number,
): number {
  return handle.client.transaction((): number => {
    const row = handle.db.select().from(pushOutbox).where(eq(pushOutbox.id, outboxId)).get();
    if (!row) return 0;
    if (row.hubAttempt === row.dispatchAttempt) return row.dispatchAttempt;
    handle.db
      .update(pushOutbox)
      .set({ hubAttempt: row.dispatchAttempt, updatedAt: new Date(nowMs).toISOString() })
      .where(eq(pushOutbox.id, outboxId))
      .run();
    return row.dispatchAttempt;
  })();
}

/** Transport failure means no Hub outcome exists; clearing it avoids a stale status from a replay. */
export function clearHubStatus(
  handle: MailCollectorDbHandle,
  outboxId: string,
  nowMs: number,
): void {
  handle.db
    .update(pushOutbox)
    .set({
      hubStatus: null,
      hubStatusReason: null,
      hubRoutesJson: null,
      hubUpdatedAt: null,
      hubAttempt: null,
      updatedAt: new Date(nowMs).toISOString(),
    })
    .where(eq(pushOutbox.id, outboxId))
    .run();
}

export function isReplayable(row: PushOutboxRow): boolean {
  if (row.status === 'failed') return true;
  if (row.status !== 'delivered') return false;
  return row.hubStatus !== null && REPLAYABLE_HUB_STATUSES[row.hubStatus] === true;
}

/**
 * A queued row can be pulled forward immediately instead of waiting for its backoff.
 *
 * This is *not* a replay: the dispatch generation and idempotency key stay untouched, so the Hub
 * deduplicates the duplicate delivery instead of treating it as a fresh dispatch.
 */
export function isPendingRetryable(row: { status: string }): boolean {
  return row.status === 'pending';
}

/** How an operator retry acts on a row: pull a queued row forward, or replay a settled one. */
export type OutboxRetryMode = 'immediate' | 'replay';

/** Retry mode for a row, or `null` when the row cannot be retried right now. */
export function retryModeFor(row: PushOutboxRow): OutboxRetryMode | null {
  if (isPendingRetryable(row)) return 'immediate';
  if (isReplayable(row)) return 'replay';
  return null;
}

/** Every row an operator may retry right now: queued rows immediately, settled rows as a replay. */
export function isRetryable(row: PushOutboxRow): boolean {
  return retryModeFor(row) !== null;
}

/**
 * Only an in-flight row is off limits for deletion: a queued row is safe to drop (the worker only
 * claims `pending` rows), and every settled status is already finished with the Hub.
 */
export function isPurgeable(row: { status: string }): boolean {
  return row.status !== 'processing';
}

/**
 * Splits a queued row into "never sent yet" and "sent, waiting out the backoff".
 *
 * The console needs the difference: a first-time row has no error to show, while a waiting row is
 * counting down to an automatic retry that the operator can also trigger right away.
 */
export type OutboxPendingPhase = 'first' | 'retry';

export function pendingPhase(row: {
  status: string;
  attemptCount: number;
}): OutboxPendingPhase | null {
  if (row.status !== 'pending') return null;
  return row.attemptCount > 0 ? 'retry' : 'first';
}

export interface HubRouteSummaryView {
  channelAlias: string;
  status: string;
  acceptedCount: number;
  reason?: string;
}

/** Parses the stored per-route summary for API responses; malformed rows degrade to an empty list. */
export function parseHubRoutes(raw: string | null): HubRouteSummaryView[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return [];
      const candidate = entry as Record<string, unknown>;
      if (typeof candidate.channelAlias !== 'string' || typeof candidate.status !== 'string') {
        return [];
      }
      return [
        {
          channelAlias: candidate.channelAlias,
          status: candidate.status,
          acceptedCount: typeof candidate.acceptedCount === 'number' ? candidate.acceptedCount : 0,
          ...(typeof candidate.reason === 'string' ? { reason: candidate.reason } : {}),
        },
      ];
    });
  } catch {
    return [];
  }
}
