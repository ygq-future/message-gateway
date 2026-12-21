import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Encrypted, event-scoped redaction mappings.
 *
 * A row records one placeholder that was handed to an external AI node so the operator can later
 * prove what was hidden and how it was restored. `value_enc` is AES-256-GCM sealed with the hub
 * master key and bound to the row id; `context` keeps a short, already-redacted excerpt so a row
 * stays readable without decrypting anything. Rows never outlive their retention window.
 */
export const redactionMappings = sqliteTable(
  'redaction_mappings',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id').notNull(),
    auditId: text('audit_id'),
    sourceKey: text('source_key').notNull(),
    field: text('field').notNull(),
    placeholder: text('placeholder').notNull(),
    placeholderType: text('placeholder_type').notNull(),
    ruleId: text('rule_id').notNull().default(''),
    ruleKey: text('rule_key').notNull().default(''),
    /** Offsets of the hit in the original field text; identifies the same span in the audit copy. */
    spanStart: integer('span_start').notNull().default(-1),
    spanEnd: integer('span_end').notNull().default(-1),
    context: text('context').notNull().default(''),
    valueEnc: text('value_enc').notNull(),
    restorationStatus: text('restoration_status').notNull().default('not_applied'),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (table) => [
    index('idx_redaction_mappings_event').on(table.eventId, table.createdAt),
    index('idx_redaction_mappings_created').on(table.createdAt),
    index('idx_redaction_mappings_expiry').on(table.expiresAt),
    index('idx_redaction_mappings_placeholder').on(table.placeholder),
  ],
);

export type RedactionMappingRow = typeof redactionMappings.$inferSelect;
export type RedactionMappingInsert = typeof redactionMappings.$inferInsert;
