import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { MAIL_ACCOUNT_DEFAULTS } from '@mg/shared/defaults';

export const MAIL_ACCOUNTS_TABLE = 'mail_accounts';

export const mailAccounts = sqliteTable(
  MAIL_ACCOUNTS_TABLE,
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    providerPreset: text('provider_preset').notNull().default(MAIL_ACCOUNT_DEFAULTS.providerPreset),
    emailAddress: text('email_address').notNull(),
    imapHost: text('imap_host').notNull(),
    imapPort: integer('imap_port').notNull().default(MAIL_ACCOUNT_DEFAULTS.imapPort),
    imapSecure: integer('imap_secure', { mode: 'boolean' })
      .notNull()
      .default(MAIL_ACCOUNT_DEFAULTS.imapSecure),
    username: text('username').notNull(),
    secretEnc: text('secret_enc').notNull(),
    authType: text('auth_type').notNull().default(MAIL_ACCOUNT_DEFAULTS.authType),
    oauthConfigEnc: text('oauth_config_enc'),
    /**
     * Stable event `sourceKey` emitted for this mailbox. Legacy custom values are preserved so
     * existing routing rules keep working; it is no longer exposed or editable in the admin API.
     */
    hubSourceKey: text('hub_source_key').notNull().default('mail-collector'),
    foldersJson: text('folders_json')
      .notNull()
      .default(JSON.stringify(MAIL_ACCOUNT_DEFAULTS.folders)),
    pollIntervalSeconds: integer('poll_interval_seconds')
      .notNull()
      .default(MAIL_ACCOUNT_DEFAULTS.pollIntervalSeconds),
    firstSyncPolicy: text('first_sync_policy')
      .notNull()
      .default(MAIL_ACCOUNT_DEFAULTS.firstSyncPolicy),
    latestN: integer('latest_n').notNull().default(MAIL_ACCOUNT_DEFAULTS.latestN),
    bodyMaxChars: integer('body_max_chars').notNull().default(MAIL_ACCOUNT_DEFAULTS.bodyMaxChars),
    enabled: integer('enabled', { mode: 'boolean' })
      .notNull()
      .default(MAIL_ACCOUNT_DEFAULTS.enabled),
    proxyMode: text('proxy_mode').notNull().default(MAIL_ACCOUNT_DEFAULTS.proxyMode),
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
    /**
     * Dispatch generation sent to the Hub as `x-mg-dispatch-generation`. A manual replay bumps it so
     * a late callback for the previous generation can be recognised and ignored.
     */
    dispatchAttempt: integer('dispatch_attempt').notNull().default(0),
    attemptCount: integer('attempt_count').notNull().default(0),
    nextAttemptAt: integer('next_attempt_at').notNull(),
    lastError: text('last_error'),
    lastStatusCode: integer('last_status_code'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deliveredAt: text('delivered_at'),
    /** Terminal Hub outcome (`dispatched|partial|suppressed|deduplicated|unrouted|failed`). */
    hubStatus: text('hub_status'),
    hubStatusReason: text('hub_status_reason'),
    /** Per-route Hub outcome summary, JSON encoded; never contains mail body text. */
    hubRoutesJson: text('hub_routes_json'),
    hubUpdatedAt: text('hub_updated_at'),
    /** Generation that produced `hubStatus`; older generations are stale by definition. */
    hubAttempt: integer('hub_attempt'),
    /** Poll run that fetched this message, when collected by IMAP sync. */
    pollLogId: text('poll_log_id'),
  },
  (table) => [
    uniqueIndex('uq_push_outbox_idempotency_key').on(table.idempotencyKey),
    index('idx_push_outbox_due').on(table.status, table.nextAttemptAt),
    index('idx_push_outbox_created').on(table.createdAt),
    index('idx_push_outbox_source').on(table.sourceKey),
    index('idx_push_outbox_hub_status').on(table.hubStatus),
    index('idx_push_outbox_poll_log').on(table.pollLogId),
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
    trigger: text('trigger'),
    connectionReused: integer('connection_reused', { mode: 'boolean' }),
    connectMs: integer('connect_ms'),
    openFolderMs: integer('open_folder_ms'),
    fetchMs: integer('fetch_ms'),
    parseMs: integer('parse_ms'),
    persistMs: integer('persist_ms'),
    messagesJson: text('messages_json'),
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

export const mailCollectorSchema = {
  mailAccounts,
  mailboxCursors,
  pushOutbox,
  pollLogs,
};

export type MailCollectorSchema = typeof mailCollectorSchema;
export type MailAccountRow = typeof mailAccounts.$inferSelect;
export type MailboxCursorRow = typeof mailboxCursors.$inferSelect;
export type PushOutboxRow = typeof pushOutbox.$inferSelect;
export type PollLogRow = typeof pollLogs.$inferSelect;
