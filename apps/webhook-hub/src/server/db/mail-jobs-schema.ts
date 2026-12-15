import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * Durable queue for internal mail events accepted from Mail Collector.
 *
 * The Hub answers `202` only after the row is committed, then processes it asynchronously and
 * posts the terminal outcome back to Mail. `(event_id, attempt)` is unique so a replayed dispatch
 * generation cannot enqueue twice, and `payload_json` holds the exact `CanonicalEvent` that was
 * accepted (never re-derived from a callback).
 */
export const mailJobs = sqliteTable(
  'mail_jobs',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    sourceKey: text('source_key').notNull(),
    /** Dispatch generation from Mail; `0` for legacy senders that never send the header. */
    attempt: integer('attempt').notNull().default(0),
    status: text('status').notNull().default('queued'),
    /**
     * AES-256-GCM ciphertext of the accepted `CanonicalEvent` (AAD bound to the job id). Mail
     * bodies and sender addresses are personal data, so the queue never stores them in clear.
     * Cleared as soon as the job reaches a terminal state; only queued/processing jobs hold it.
     */
    payloadEnc: text('payload_enc'),
    receivedAt: text('received_at').notNull(),
    contentType: text('content_type'),
    /** Encrypted allow-listed request headers; `authorization`/`cookie` are never persisted. */
    headersEnc: text('headers_enc'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    startedAt: integer('started_at'),
    finishedAt: integer('finished_at'),
    attemptCount: integer('attempt_count').notNull().default(0),
    nextAttemptAt: integer('next_attempt_at').notNull(),
    lastError: text('last_error'),
    auditId: text('audit_id'),
    hubStatus: text('hub_status'),
    hubStatusReason: text('hub_status_reason'),
    routesJson: text('routes_json').notNull().default('[]'),
    /** `pending | delivered | abandoned`; a terminal Hub status is not lost when Mail is down. */
    callbackStatus: text('callback_status').notNull().default('pending'),
    callbackAttemptCount: integer('callback_attempt_count').notNull().default(0),
    callbackNextAttemptAt: integer('callback_next_attempt_at'),
    callbackLastError: text('callback_last_error'),
    callbackCompletedAt: integer('callback_completed_at'),
  },
  (table) => [
    uniqueIndex('uq_mail_jobs_event_attempt').on(table.eventId, table.attempt),
    index('idx_mail_jobs_claim').on(table.status, table.nextAttemptAt),
    index('idx_mail_jobs_callback').on(table.callbackStatus, table.callbackNextAttemptAt),
    index('idx_mail_jobs_event').on(table.eventId, table.createdAt),
  ],
);

export type MailJobRow = typeof mailJobs.$inferSelect;
export type MailJobInsert = typeof mailJobs.$inferInsert;
