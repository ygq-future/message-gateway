import { z } from 'zod';

/** Canonical event schema version shared with `CanonicalEvent v1`. */
export const CANONICAL_EVENT_SCHEMA_VERSION = 1 as const;

/**
 * Dispatch generation header sent by Mail Collector on `POST /internal/v1/events`.
 *
 * A manual replay or a retry after a permanent failure increments the generation. Hub echoes it
 * in the status callback and Mail drops any callback whose generation is older than its own, so a
 * late callback for an abandoned attempt can never overwrite a newer attempt's outcome.
 */
export const MAIL_DISPATCH_GENERATION_HEADER = 'x-mg-dispatch-generation';

/** Highest generation Mail Collector can produce; keeps the header a bounded decimal integer. */
export const MAIL_DISPATCH_GENERATION_MAX = 1_000_000;

/**
 * Terminal outcome of Hub processing for one internal mail event.
 *
 * This is *not* device delivery: `dispatched` means every matched route was accepted by the Chat
 * Gateway delivery queue. Device-level success/failure stays inside the Chat Gateway.
 */
export const mailHubStatusSchema = z.enum([
  'processing',
  'dispatched',
  'partial',
  'suppressed',
  'deduplicated',
  'unrouted',
  'failed',
]);
export type MailHubStatus = z.infer<typeof mailHubStatusSchema>;

/** Terminal statuses a Hub callback may carry; `processing` never reaches Mail. */
export const mailHubFinalStatusSchema = mailHubStatusSchema.exclude(['processing']);
export type MailHubFinalStatus = z.infer<typeof mailHubFinalStatusSchema>;

/** Per-route outcome summary carried back to Mail for operator inspection. */
export const mailHubRouteSummarySchema = z.object({
  channelAlias: z.string().min(1),
  status: z.enum(['dispatched', 'deduplicated', 'dropped', 'failed']),
  acceptedCount: z.number().int().nonnegative().default(0),
  reason: z.string().max(300).optional(),
});
export type MailHubRouteSummary = z.infer<typeof mailHubRouteSummarySchema>;

/**
 * Hub → Mail final status callback (`POST /internal/v1/event-status`).
 *
 * Idempotent per `(eventId, attempt)`: Mail keeps the newest `attempt` and ignores replays of an
 * already applied attempt, so retried callbacks and duplicate deliveries converge.
 */
export const mailEventStatusCallbackSchema = z.object({
  schemaVersion: z.literal(CANONICAL_EVENT_SCHEMA_VERSION),
  eventId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  /** Dispatch generation echoed from `MAIL_DISPATCH_GENERATION_HEADER`. Legacy senders are `0`. */
  attempt: z.number().int().nonnegative().max(MAIL_DISPATCH_GENERATION_MAX),
  status: mailHubFinalStatusSchema,
  reason: z.string().max(300).optional(),
  auditId: z.string().min(1).optional(),
  routes: z.array(mailHubRouteSummarySchema).max(50).default([]),
  processedAt: z.iso.datetime({ offset: true }),
});
export type MailEventStatusCallback = z.infer<typeof mailEventStatusCallbackSchema>;

/** Mail acknowledgement for the status callback; `stale`/`unknown` are still `200`. */
export const mailEventStatusResponseSchema = z.object({
  ok: z.literal(true),
  outcome: z.enum(['applied', 'duplicate', 'stale', 'unknown']),
});
export type MailEventStatusResponse = z.infer<typeof mailEventStatusResponseSchema>;
