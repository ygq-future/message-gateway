import { DEFAULT_PUSH } from '@mg/shared/defaults';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import {
  DELIVERY_DEFAULTS,
  PROVIDER_ACCOUNT_DEFAULTS,
  QUOTA_DEFAULTS,
  RECORD_DEFAULTS,
} from '../defaults';

export const providerAccounts = sqliteTable(
  'provider_accounts',
  {
    id: text('id').primaryKey(),
    providerType: text('provider_type').notNull(),
    name: text('name').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(RECORD_DEFAULTS.enabled),
    configJson: text('config_json').notNull().default('{}'),
    secretEnc: text('secret_enc').notNull(),
    /** `inherit` follows the global proxy, `direct` bypasses it, `custom` pins `proxyUrl`. */
    proxyMode: text('proxy_mode').notNull().default(PROVIDER_ACCOUNT_DEFAULTS.proxyMode),
    proxyUrl: text('proxy_url'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_provider_accounts_type').on(table.providerType)],
);

export const channelAliases = sqliteTable('channel_aliases', {
  id: text('id').primaryKey(),
  alias: text('alias').notNull().unique(),
  displayName: text('display_name').notNull(),
  description: text('description'),
  /** `auto` | `destination` | `group`. */
  kind: text('kind').notNull().default('auto'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(RECORD_DEFAULTS.enabled),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const channelBindings = sqliteTable(
  'channel_bindings',
  {
    id: text('id').primaryKey(),
    channelAliasId: text('channel_alias_id')
      .notNull()
      .references(() => channelAliases.id, { onDelete: 'cascade' }),
    providerAccountId: text('provider_account_id')
      .notNull()
      .references(() => providerAccounts.id, { onDelete: 'cascade' }),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    targetLabel: text('target_label'),
    /** `auto` | `private` | `group`. */
    chatKind: text('chat_kind').notNull().default('auto'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(RECORD_DEFAULTS.enabled),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_channel_bindings_tuple').on(
      table.channelAliasId,
      table.providerAccountId,
      table.targetType,
      table.targetId,
    ),
    index('idx_channel_bindings_alias').on(table.channelAliasId),
    index('idx_channel_bindings_account').on(table.providerAccountId),
  ],
);

export const deliveryJobs = sqliteTable(
  'delivery_jobs',
  {
    id: text('id').primaryKey(),
    dispatchId: text('dispatch_id').notNull(),
    eventId: text('event_id'),
    requestId: text('request_id'),
    channelAliasId: text('channel_alias_id').notNull(),
    channelAlias: text('channel_alias').notNull(),
    bindingId: text('binding_id').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    providerType: text('provider_type').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    title: text('title'),
    content: text('content').notNull(),
    format: text('format').notNull().default(DEFAULT_PUSH.format),
    urgency: text('urgency').notNull().default(DEFAULT_PUSH.urgency),
    metadataJson: text('metadata_json').notNull().default('{}'),
    status: text('status').notNull().default('pending'),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(DELIVERY_DEFAULTS.maxAttempts),
    nextAttemptAt: integer('next_attempt_at').notNull(),
    lastError: text('last_error'),
    lastErrorCode: text('last_error_code'),
    providerMessageId: text('provider_message_id'),
    usedFallbackFormat: integer('used_fallback_format', { mode: 'boolean' })
      .notNull()
      .default(false),
    chunkCount: integer('chunk_count').notNull().default(1),
    quotaWarning: integer('quota_warning', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deliveredAt: text('delivered_at'),
    lastAttemptStartedAt: text('last_attempt_started_at'),
    lastAttemptDurationMs: integer('last_attempt_duration_ms'),
    queueWaitMs: integer('queue_wait_ms'),
    totalDurationMs: integer('total_duration_ms'),
  },
  (table) => [
    uniqueIndex('uq_delivery_jobs_dispatch_binding').on(table.dispatchId, table.bindingId),
    index('idx_delivery_jobs_due').on(table.status, table.nextAttemptAt),
    index('idx_delivery_jobs_created').on(table.createdAt),
    index('idx_delivery_jobs_account').on(table.providerAccountId),
  ],
);

export const quotaCounters = sqliteTable(
  'quota_counters',
  {
    id: text('id').primaryKey(),
    providerAccountId: text('provider_account_id')
      .notNull()
      .references(() => providerAccounts.id, { onDelete: 'cascade' }),
    providerType: text('provider_type').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    quotaDate: text('quota_date').notNull(),
    sentCount: integer('sent_count').notNull().default(0),
    dailyLimit: integer('daily_limit').notNull().default(QUOTA_DEFAULTS.qqDailyLimit),
    warningThreshold: integer('warning_threshold')
      .notNull()
      .default(QUOTA_DEFAULTS.qqWarningThreshold),
    warningTriggered: integer('warning_triggered', { mode: 'boolean' }).notNull().default(false),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_quota_counters_key').on(
      table.providerAccountId,
      table.targetType,
      table.targetId,
      table.quotaDate,
    ),
    index('idx_quota_counters_date').on(table.quotaDate),
  ],
);

export const CHAT_GATEWAY_SYSTEM_SETTINGS_TABLE = 'chat_gateway_system_settings';

export const systemSettings = sqliteTable(CHAT_GATEWAY_SYSTEM_SETTINGS_TABLE, {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const chatGatewaySchema = {
  providerAccounts,
  channelAliases,
  channelBindings,
  deliveryJobs,
  quotaCounters,
  systemSettings,
};

export type ChatGatewaySchema = typeof chatGatewaySchema;
export type ProviderAccountRow = typeof providerAccounts.$inferSelect;
export type ChannelAliasRow = typeof channelAliases.$inferSelect;
export type ChannelBindingRow = typeof channelBindings.$inferSelect;
export type DeliveryJobRow = typeof deliveryJobs.$inferSelect;
export type QuotaCounterRow = typeof quotaCounters.$inferSelect;
export type SystemSettingRow = typeof systemSettings.$inferSelect;
