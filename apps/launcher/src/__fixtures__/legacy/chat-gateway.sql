CREATE TABLE IF NOT EXISTS provider_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  provider_type TEXT NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL DEFAULT '{}',
  secret_enc TEXT NOT NULL,
  proxy_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_provider_accounts_type ON provider_accounts (provider_type);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS channel_aliases (
  id TEXT PRIMARY KEY NOT NULL,
  alias TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  description TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS channel_bindings (
  id TEXT PRIMARY KEY NOT NULL,
  channel_alias_id TEXT NOT NULL REFERENCES channel_aliases(id) ON DELETE CASCADE,
  provider_account_id TEXT NOT NULL REFERENCES provider_accounts(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_label TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_channel_bindings_tuple
  ON channel_bindings (channel_alias_id, provider_account_id, target_type, target_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_channel_bindings_alias ON channel_bindings (channel_alias_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_channel_bindings_account ON channel_bindings (provider_account_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS delivery_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  dispatch_id TEXT NOT NULL,
  event_id TEXT,
  request_id TEXT,
  channel_alias_id TEXT NOT NULL,
  channel_alias TEXT NOT NULL,
  binding_id TEXT NOT NULL,
  provider_account_id TEXT NOT NULL,
  provider_type TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  title TEXT,
  content TEXT NOT NULL,
  format TEXT NOT NULL DEFAULT 'markdown',
  urgency TEXT NOT NULL DEFAULT 'normal',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  last_error_code TEXT,
  provider_message_id TEXT,
  used_fallback_format INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 1,
  quota_warning INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivered_at TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_delivery_jobs_dispatch_binding
  ON delivery_jobs (dispatch_id, binding_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_delivery_jobs_due ON delivery_jobs (status, next_attempt_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_delivery_jobs_created ON delivery_jobs (created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_delivery_jobs_account ON delivery_jobs (provider_account_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS quota_counters (
  id TEXT PRIMARY KEY NOT NULL,
  provider_account_id TEXT NOT NULL REFERENCES provider_accounts(id) ON DELETE CASCADE,
  provider_type TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  quota_date TEXT NOT NULL,
  sent_count INTEGER NOT NULL DEFAULT 0,
  daily_limit INTEGER NOT NULL DEFAULT 1000,
  warning_threshold INTEGER NOT NULL DEFAULT 800,
  warning_triggered INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_quota_counters_key
  ON quota_counters (provider_account_id, target_type, target_id, quota_date);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_quota_counters_date ON quota_counters (quota_date);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
ALTER TABLE provider_accounts ADD COLUMN proxy_mode TEXT NOT NULL DEFAULT 'inherit';
--> statement-breakpoint
UPDATE provider_accounts
SET proxy_mode = 'custom'
WHERE proxy_url IS NOT NULL AND trim(proxy_url) <> '';
--> statement-breakpoint
ALTER TABLE channel_aliases ADD COLUMN kind TEXT NOT NULL DEFAULT 'auto';
--> statement-breakpoint
ALTER TABLE channel_bindings ADD COLUMN chat_kind TEXT NOT NULL DEFAULT 'auto';
--> statement-breakpoint
