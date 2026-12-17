CREATE TABLE IF NOT EXISTS mail_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  provider_preset TEXT NOT NULL DEFAULT 'custom',
  email_address TEXT NOT NULL,
  imap_host TEXT NOT NULL,
  imap_port INTEGER NOT NULL DEFAULT 993,
  imap_secure INTEGER NOT NULL DEFAULT 1,
  username TEXT NOT NULL,
  secret_enc TEXT NOT NULL,
  auth_type TEXT NOT NULL DEFAULT 'password',
  oauth_config_enc TEXT,
  hub_source_key TEXT NOT NULL DEFAULT 'mail-collector',
  folders_json TEXT NOT NULL DEFAULT '["INBOX"]',
  poll_interval_seconds INTEGER NOT NULL DEFAULT 300,
  first_sync_policy TEXT NOT NULL DEFAULT 'future_only',
  latest_n INTEGER NOT NULL DEFAULT 10,
  body_max_chars INTEGER NOT NULL DEFAULT 8000,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_polled_at TEXT,
  last_poll_status TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_mail_accounts_enabled ON mail_accounts (enabled);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS mailbox_cursors (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
  folder TEXT NOT NULL,
  uid_validity INTEGER NOT NULL,
  last_uid INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_mailbox_cursors_account_folder
  ON mailbox_cursors (account_id, folder);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_mailbox_cursors_account ON mailbox_cursors (account_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS push_outbox (
  id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  source_key TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  last_status_code INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivered_at TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_push_outbox_idempotency_key
  ON push_outbox (idempotency_key);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_push_outbox_due ON push_outbox (status, next_attempt_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_push_outbox_created ON push_outbox (created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_push_outbox_source ON push_outbox (source_key);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS poll_logs (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
  folder TEXT NOT NULL,
  status TEXT NOT NULL,
  fetched_count INTEGER NOT NULL DEFAULT 0,
  emitted_count INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_poll_logs_account_started ON poll_logs (account_id, started_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_poll_logs_started ON poll_logs (started_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
ALTER TABLE mail_accounts ADD COLUMN proxy_mode TEXT NOT NULL DEFAULT 'inherit';
--> statement-breakpoint
ALTER TABLE mail_accounts ADD COLUMN proxy_url TEXT;
--> statement-breakpoint
ALTER TABLE mail_accounts ADD COLUMN last_error_code TEXT;
--> statement-breakpoint
ALTER TABLE poll_logs ADD COLUMN error_code TEXT;
--> statement-breakpoint
ALTER TABLE push_outbox ADD COLUMN dispatch_attempt INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE push_outbox ADD COLUMN hub_status TEXT;
--> statement-breakpoint
ALTER TABLE push_outbox ADD COLUMN hub_status_reason TEXT;
--> statement-breakpoint
ALTER TABLE push_outbox ADD COLUMN hub_routes_json TEXT;
--> statement-breakpoint
ALTER TABLE push_outbox ADD COLUMN hub_updated_at TEXT;
--> statement-breakpoint
ALTER TABLE push_outbox ADD COLUMN hub_attempt INTEGER;
--> statement-breakpoint
CREATE INDEX idx_push_outbox_hub_status ON push_outbox (hub_status);
--> statement-breakpoint
