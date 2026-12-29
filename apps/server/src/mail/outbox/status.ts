import {
  OUTBOX_HUB_STATUSES as MAIL_HUB_STATUSES,
  type OutboxHubStatus as MailHubStatus,
  type OutboxPendingPhase,
  type OutboxRetryMode,
} from '@mg/shared/contracts';
import type { PushOutboxRow } from '../db';

export { MAIL_HUB_STATUSES, type MailHubStatus, type OutboxPendingPhase, type OutboxRetryMode };

/** Statuses that mean Hub processing did not (fully) succeed, so a manual replay is offered. */
const REPLAYABLE_HUB_STATUSES: Record<string, true> = {
  failed: true,
  partial: true,
  unrouted: true,
  suppressed: true,
  legacy: true,
};

export function isReplayable(row: PushOutboxRow): boolean {
  if (row.status === 'failed') return true;
  if (row.status !== 'delivered') return false;
  if (row.hubStatus === null) return true;
  return REPLAYABLE_HUB_STATUSES[row.hubStatus] === true;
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
