import { AI_DEFAULTS } from '@mg/shared/contracts';
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import {
  REDACTION_RULE_DEFAULTS,
  ROUTING_RULE_DEFAULTS,
  SOURCE_DEFAULTS,
} from '@mg/shared/contracts';

export const sources = sqliteTable(
  'sources',
  {
    id: text('id').primaryKey(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(SOURCE_DEFAULTS.enabled),
    sourceType: text('source_type').notNull(),
    mode: text('mode').notNull().default(SOURCE_DEFAULTS.mode),
    authType: text('auth_type').notNull(),
    authConfigJson: text('auth_config_json').notNull().default('{}'),
    secretEnc: text('secret_enc'),
    trustedInternal: integer('trusted_internal', { mode: 'boolean' })
      .notNull()
      .default(SOURCE_DEFAULTS.trustedInternal),
    adapterType: text('adapter_type').notNull(),
    adapterConfigJson: text('adapter_config_json').notNull().default('{}'),
    rateLimitJson: text('rate_limit_json').notNull().default('{}'),
    dedupWindowSeconds: integer('dedup_window_seconds')
      .notNull()
      .default(SOURCE_DEFAULTS.dedupWindowSeconds),
    dedupHeaderName: text('dedup_header_name'),
    replyConfigJson: text('reply_config_json').notNull().default('{}'),
    retainRawPayload: integer('retain_raw_payload', { mode: 'boolean' })
      .notNull()
      .default(SOURCE_DEFAULTS.retainRawPayload),
    rawRetentionDays: integer('raw_retention_days')
      .notNull()
      .default(SOURCE_DEFAULTS.rawRetentionDays),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_sources_key').on(table.key),
    index('idx_sources_enabled').on(table.enabled),
  ],
);

export const WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE = 'webhook_hub_system_settings';
export const WEBHOOK_HUB_AI_PROVIDERS_TABLE = 'ai_providers';
export const WEBHOOK_HUB_REDACTION_RULES_TABLE = 'redaction_rules';

export const systemSettings = sqliteTable(WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE, {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const mailBodyClaims = sqliteTable(
  'mail_body_claims',
  {
    key: text('key').primaryKey(),
    eventId: text('event_id').notNull(),
    accountId: text('account_id').notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (table) => [index('idx_mail_body_expiry').on(table.expiresAt)],
);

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
  WEBHOOK_HUB_REDACTION_RULES_TABLE,
  {
    id: text('id').primaryKey(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(REDACTION_RULE_DEFAULTS.description),
    category: text('category').notNull(),
    placeholderType: text('placeholder_type').notNull(),
    pattern: text('pattern').notNull(),
    flags: text('flags').notNull().default(REDACTION_RULE_DEFAULTS.flags),
    validator: text('validator').notNull().default(REDACTION_RULE_DEFAULTS.validator),
    captureGroup: integer('capture_group').notNull().default(REDACTION_RULE_DEFAULTS.captureGroup),
    enabled: integer('enabled', { mode: 'boolean' })
      .notNull()
      .default(REDACTION_RULE_DEFAULTS.enabled),
    builtIn: integer('built_in', { mode: 'boolean' }).notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(REDACTION_RULE_DEFAULTS.storedSortOrder),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_redaction_rules_key').on(table.key),
    index('idx_redaction_rules_enabled').on(table.enabled),
  ],
);

export const aiProviders = sqliteTable(
  WEBHOOK_HUB_AI_PROVIDERS_TABLE,
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    baseUrl: text('base_url').notNull(),
    apiKeyEnc: text('api_key_enc').notNull(),
    model: text('model').notNull(),
    responseLanguage: text('response_language').notNull().default(AI_DEFAULTS.responseLanguage),
    timeoutMs: integer('timeout_ms').notNull().default(AI_DEFAULTS.timeoutMs),
    priority: integer('priority').notNull().default(AI_DEFAULTS.priority),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(AI_DEFAULTS.enabled),
    proxyMode: text('proxy_mode').notNull().default('inherit'),
    proxyUrl: text('proxy_url'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    /** Lifetime counters of external analysis attempts; independent of audit retention. */
    analysisCount: integer('analysis_count').notNull().default(0),
    successCount: integer('success_count').notNull().default(0),
    failureCount: integer('failure_count').notNull().default(0),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    totalTokens: integer('total_tokens').notNull().default(0),
    /** ISO timestamp of the last recorded attempt, or the migration backfill marker. */
    statsUpdatedAt: text('stats_updated_at'),
    /** Monotonic version incremented whenever call-affecting provider fields change. */
    configVersion: integer('config_version').notNull().default(1),
    /** Monotonic probe sequence preventing stale out-of-order probe responses from qualifying a node. */
    probeSeq: integer('probe_seq').notNull().default(0),
    lastTestStatus: text('last_test_status'),
    lastTestAt: text('last_test_at'),
    lastTestError: text('last_test_error'),
    lastTestConfigVersion: integer('last_test_config_version'),
    lastTestLatencyMs: integer('last_test_latency_ms'),
  },
  (table) => [
    index('idx_ai_providers_enabled').on(table.enabled),
    index('idx_ai_providers_priority').on(table.priority),
  ],
);

export const routingRules = sqliteTable(
  'routing_rules',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    enabled: integer('enabled', { mode: 'boolean' })
      .notNull()
      .default(ROUTING_RULE_DEFAULTS.enabled),
    priority: integer('priority').notNull().default(ROUTING_RULE_DEFAULTS.priority),
    stopOnMatch: integer('stop_on_match', { mode: 'boolean' })
      .notNull()
      .default(ROUTING_RULE_DEFAULTS.stopOnMatch),
    conditionsJson: text('conditions_json').notNull().default('{}'),
    aiPolicy: text('ai_policy').notNull().default(ROUTING_RULE_DEFAULTS.aiPolicy),
    aiFailureFallback: text('ai_failure_fallback')
      .notNull()
      .default(ROUTING_RULE_DEFAULTS.aiFailureFallback),
    mode: text('mode').notNull().default(ROUTING_RULE_DEFAULTS.mode),
    contentPreset: text('content_preset')
      .notNull()
      .default(ROUTING_RULE_DEFAULTS.storedContentPreset),
    pushLocale: text('push_locale').notNull().default(ROUTING_RULE_DEFAULTS.pushLocale),
    targetChannelAlias: text('target_channel_alias').notNull(),
    /** JSON array of target channel aliases; null for legacy single-target rows. */
    targetChannelAliasesJson: text('target_channel_aliases_json'),
    version: integer('version').notNull().default(1),
    aiFailureFallbackExplicit: integer('ai_failure_fallback_explicit', { mode: 'boolean' })
      .notNull()
      .default(false),
    messageTemplate: text('message_template').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_routing_rules_order').on(table.enabled, table.priority)],
);

export const eventAudits = sqliteTable(
  'event_audits',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id').notNull(),
    sourceKey: text('source_key').notNull(),
    sourceType: text('source_type'),
    origin: text('origin').notNull(),
    status: text('status').notNull(),
    aiStatus: text('ai_status').notNull(),
    occurredAt: text('occurred_at').notNull(),
    receivedAt: text('received_at').notNull(),
    stageIngressJson: text('stage_ingress_json').notNull(),
    stageNormalizedJson: text('stage_normalized_json').notNull(),
    stageRedactionJson: text('stage_redaction_json').notNull(),
    stageAiJson: text('stage_ai_json').notNull(),
    stageRoutingJson: text('stage_routing_json').notNull(),
    rawPayloadEnc: text('raw_payload_enc'),
    rawPayloadExpiresAt: integer('raw_payload_expires_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('idx_event_audits_created').on(table.createdAt),
    index('idx_event_audits_source').on(table.sourceKey, table.createdAt),
    index('idx_event_audits_status').on(table.status, table.createdAt),
    index('idx_event_audits_ai_status').on(table.aiStatus, table.createdAt),
    index('idx_event_audits_raw_expiry').on(table.rawPayloadExpiresAt),
  ],
);

export const sourceNotificationStates = sqliteTable('source_notification_states', {
  sourceRef: text('source_ref').primaryKey(),
  paused: integer('paused', { mode: 'boolean' }).notNull().default(false),
  pausedAt: text('paused_at'),
  updatedAt: text('updated_at').notNull(),
});

export type SourceRow = typeof sources.$inferSelect;
export type SourceInsert = typeof sources.$inferInsert;
export type RedactionRuleRow = typeof redactionRules.$inferSelect;
export type RedactionRuleInsert = typeof redactionRules.$inferInsert;
export type AiProviderRow = typeof aiProviders.$inferSelect;
export type AiProviderInsert = typeof aiProviders.$inferInsert;
export type RoutingRuleRow = typeof routingRules.$inferSelect;
export type RoutingRuleInsert = typeof routingRules.$inferInsert;
export type EventAuditRow = typeof eventAudits.$inferSelect;
export type EventAuditInsert = typeof eventAudits.$inferInsert;
export type SourceNotificationStateRow = typeof sourceNotificationStates.$inferSelect;
