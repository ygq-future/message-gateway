import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const mailAccounts = sqliteTable(
  'mail_accounts',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    providerPreset: text('provider_preset').notNull().default('custom'),
    emailAddress: text('email_address').notNull(),
    imapHost: text('imap_host').notNull(),
    imapPort: integer('imap_port').notNull().default(993),
    imapSecure: integer('imap_secure', { mode: 'boolean' }).notNull().default(true),
    username: text('username').notNull(),
    secretEnc: text('secret_enc').notNull(),
    authType: text('auth_type').notNull().default('password'),
    oauthConfigEnc: text('oauth_config_enc'),
    /**
     * Stable event `sourceKey` emitted for this mailbox. Legacy custom values are preserved so
     * existing routing rules keep working; it is no longer exposed or editable in the admin API.
     */
    hubSourceKey: text('hub_source_key').notNull().default('mail-collector'),
    foldersJson: text('folders_json').notNull().default('["INBOX"]'),
    pollIntervalSeconds: integer('poll_interval_seconds').notNull().default(300),
    firstSyncPolicy: text('first_sync_policy').notNull().default('future_only'),
    latestN: integer('latest_n').notNull().default(10),
    bodyMaxChars: integer('body_max_chars').notNull().default(8000),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    proxyMode: text('proxy_mode').notNull().default('inherit'),
    proxyUrl: text('proxy_url'),
    lastPolledAt: text('last_polled_at'),
    lastPollStatus: text('last_poll_status'),
    lastError: text('last_error'),
    lastErrorCode: text('last_error_code'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_mail_accounts_enabled').on(table.enabled)],
);

export const mailboxCursors = sqliteTable(
  'mailbox_cursors',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => mailAccounts.id, { onDelete: 'cascade' }),
    folder: text('folder').notNull(),
    uidValidity: integer('uid_validity').notNull(),
    lastUid: integer('last_uid').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_mailbox_cursors_account_folder').on(table.accountId, table.folder),
    index('idx_mailbox_cursors_account').on(table.accountId),
  ],
);

export const pushOutbox = sqliteTable(
  'push_outbox',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    sourceKey: text('source_key').notNull(),
    payloadJson: text('payload_json').notNull(),
    status: text('status').notNull().default('pending'),
    attemptCount: integer('attempt_count').notNull().default(0),
    nextAttemptAt: integer('next_attempt_at').notNull(),
    lastError: text('last_error'),
    lastStatusCode: integer('last_status_code'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deliveredAt: text('delivered_at'),
  },
  (table) => [
    uniqueIndex('uq_push_outbox_idempotency_key').on(table.idempotencyKey),
    index('idx_push_outbox_due').on(table.status, table.nextAttemptAt),
    index('idx_push_outbox_created').on(table.createdAt),
    index('idx_push_outbox_source').on(table.sourceKey),
  ],
);

export const pollLogs = sqliteTable(
  'poll_logs',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => mailAccounts.id, { onDelete: 'cascade' }),
    folder: text('folder').notNull(),
    status: text('status').notNull(),
    fetchedCount: integer('fetched_count').notNull().default(0),
    emittedCount: integer('emitted_count').notNull().default(0),
    durationMs: integer('duration_ms').notNull().default(0),
    error: text('error'),
    errorCode: text('error_code'),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at').notNull(),
  },
  (table) => [
    index('idx_poll_logs_account_started').on(table.accountId, table.startedAt),
    index('idx_poll_logs_started').on(table.startedAt),
  ],
);

export const systemSettings = sqliteTable('system_settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const mailCollectorSchema = {
  mailAccounts,
  mailboxCursors,
  pushOutbox,
  pollLogs,
  systemSettings,
};

export type MailCollectorSchema = typeof mailCollectorSchema;
export type MailAccountRow = typeof mailAccounts.$inferSelect;
export type MailboxCursorRow = typeof mailboxCursors.$inferSelect;
export type PushOutboxRow = typeof pushOutbox.$inferSelect;
export type PollLogRow = typeof pollLogs.$inferSelect;
export type SystemSettingRow = typeof systemSettings.$inferSelect;
