import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Encrypted record of one failed external AI exchange.
 *
 * Only failures are stored: a successful analysis writes nothing. `prompt_enc` seals the complete
 * system prompt and the exact placeholder-safe user message that left the host, and
 * `response_enc` seals the raw provider body in full (including non-2xx replies and unparsable
 * bodies) so an operator can diagnose the node without replaying the request. Neither column ever
 * holds an API key, an authentication header or a placeholder-to-original mapping.
 */
export const aiFailures = sqliteTable(
  'ai_failures',
  {
    id: text('id').primaryKey(),
    /** Node identity at the time of the failure; null when the node row was removed. */
    providerId: text('provider_id'),
    providerName: text('provider_name').notNull(),
    model: text('model').notNull(),
    /** `analysis` for a pipeline call, `probe` for an operator-initiated connectivity test. */
    kind: text('kind').notNull(),
    status: text('status').notNull(),
    eventId: text('event_id'),
    sourceKey: text('source_key'),
    /** HTTP status of the provider reply; null when no reply arrived (timeout or connect error). */
    httpStatus: integer('http_status'),
    latencyMs: integer('latency_ms').notNull(),
    /** Provider-safe failure explanation; never embeds the response body. */
    error: text('error').notNull().default(''),
    promptEnc: text('prompt_enc').notNull(),
    responseEnc: text('response_enc'),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (table) => [
    index('idx_ai_failures_created').on(table.createdAt),
    index('idx_ai_failures_expiry').on(table.expiresAt),
    index('idx_ai_failures_provider').on(table.providerId, table.createdAt),
    index('idx_ai_failures_status').on(table.status, table.createdAt),
  ],
);

export type AiFailureRow = typeof aiFailures.$inferSelect;
export type AiFailureInsert = typeof aiFailures.$inferInsert;
