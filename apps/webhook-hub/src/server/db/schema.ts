import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const sources = sqliteTable(
  'sources',
  {
    id: text('id').primaryKey(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    sourceType: text('source_type').notNull(),
    mode: text('mode').notNull().default('pipeline'),
    authType: text('auth_type').notNull(),
    authConfigJson: text('auth_config_json').notNull().default('{}'),
    secretEnc: text('secret_enc'),
    trustedInternal: integer('trusted_internal', { mode: 'boolean' }).notNull().default(false),
    adapterType: text('adapter_type').notNull(),
    adapterConfigJson: text('adapter_config_json').notNull().default('{}'),
    rateLimitJson: text('rate_limit_json').notNull().default('{}'),
    dedupWindowSeconds: integer('dedup_window_seconds').notNull().default(300),
    dedupHeaderName: text('dedup_header_name'),
    replyConfigJson: text('reply_config_json').notNull().default('{}'),
    retainRawPayload: integer('retain_raw_payload', { mode: 'boolean' }).notNull().default(false),
    rawRetentionDays: integer('raw_retention_days').notNull().default(7),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_sources_key').on(table.key),
    index('idx_sources_enabled').on(table.enabled),
  ],
);

export const systemSettings = sqliteTable('system_settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const dedupKeys = sqliteTable(
  'dedup_keys',
  {
    sourceKey: text('source_key').notNull(),
    dedupKey: text('dedup_key').notNull(),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sourceKey, table.dedupKey] }),
    index('idx_dedup_keys_expires').on(table.expiresAt),
  ],
);

export const redactionRules = sqliteTable(
  'redaction_rules',
  {
    id: text('id').primaryKey(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    category: text('category').notNull(),
    placeholderType: text('placeholder_type').notNull(),
    pattern: text('pattern').notNull(),
    flags: text('flags').notNull().default('g'),
    validator: text('validator').notNull().default('none'),
    captureGroup: integer('capture_group').notNull().default(0),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    builtIn: integer('built_in', { mode: 'boolean' }).notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_redaction_rules_key').on(table.key),
    index('idx_redaction_rules_enabled').on(table.enabled),
  ],
);

export const aiProviders = sqliteTable(
  'ai_providers',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    baseUrl: text('base_url').notNull(),
    apiKeyEnc: text('api_key_enc').notNull(),
    model: text('model').notNull(),
    timeoutMs: integer('timeout_ms').notNull().default(8000),
    priority: integer('priority').notNull().default(100),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_ai_providers_enabled').on(table.enabled),
    index('idx_ai_providers_priority').on(table.priority),
  ],
);

export type SourceRow = typeof sources.$inferSelect;
export type SourceInsert = typeof sources.$inferInsert;
export type RedactionRuleRow = typeof redactionRules.$inferSelect;
export type RedactionRuleInsert = typeof redactionRules.$inferInsert;
export type AiProviderRow = typeof aiProviders.$inferSelect;
export type AiProviderInsert = typeof aiProviders.$inferInsert;
