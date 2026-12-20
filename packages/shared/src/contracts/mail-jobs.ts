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

/** Terminal outcome returned by Webhook Hub when processing an internal mail event. */
export const mailHubOutcomeSchema = z.object({
  status: mailHubFinalStatusSchema,
  reason: z.string().max(300).optional(),
  auditId: z.string().min(1).optional(),
  routes: z.array(mailHubRouteSummarySchema).max(50).default([]),
  processedAt: z.iso.datetime({ offset: true }),
});
export type MailHubOutcome = z.infer<typeof mailHubOutcomeSchema>;

/**
 * Hub outcome applied to a `push_outbox` row, keyed by `(eventId, idempotencyKey, attempt)`.
 * Mail keeps the newest `attempt` and ignores replays of an already applied attempt.
 */
export const mailEventStatusCallbackSchema = mailHubOutcomeSchema.extend({
  schemaVersion: z.literal(CANONICAL_EVENT_SCHEMA_VERSION),
  eventId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  /** Dispatch generation echoed from `MAIL_DISPATCH_GENERATION_HEADER`. */
  attempt: z.number().int().nonnegative().max(MAIL_DISPATCH_GENERATION_MAX),
});
export type MailEventStatusCallback = z.infer<typeof mailEventStatusCallbackSchema>;
