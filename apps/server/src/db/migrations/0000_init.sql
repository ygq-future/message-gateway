CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY NOT NULL,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  source_type TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'pipeline',
  auth_type TEXT NOT NULL,
  auth_config_json TEXT NOT NULL DEFAULT '{}',
  secret_enc TEXT,
  trusted_internal INTEGER NOT NULL DEFAULT 0,
  adapter_type TEXT NOT NULL,
  adapter_config_json TEXT NOT NULL DEFAULT '{}',
  rate_limit_json TEXT NOT NULL DEFAULT '{}',
  dedup_window_seconds INTEGER NOT NULL DEFAULT 300,
  dedup_header_name TEXT,
  reply_config_json TEXT NOT NULL DEFAULT '{}',
  retain_raw_payload INTEGER NOT NULL DEFAULT 0,
  raw_retention_days INTEGER NOT NULL DEFAULT 7,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_sources_key ON sources (key);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_sources_enabled ON sources (enabled);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS webhook_hub_system_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS dedup_keys (
  source_key TEXT NOT NULL,
  dedup_key TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (source_key, dedup_key)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_dedup_keys_expires ON dedup_keys (expires_at);
