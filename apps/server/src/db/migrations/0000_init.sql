CREATE TABLE sources (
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
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE source_notification_states (
  source_ref TEXT PRIMARY KEY NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  paused_at TEXT,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE webhook_hub_system_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE dedup_keys (
  source_key TEXT NOT NULL,
  dedup_key TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (source_key, dedup_key)
);
--> statement-breakpoint
CREATE TABLE mail_body_claims (
  key TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE redaction_rules (
  id TEXT PRIMARY KEY NOT NULL,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  placeholder_type TEXT NOT NULL,
  pattern TEXT NOT NULL,
  flags TEXT NOT NULL DEFAULT 'g',
  validator TEXT NOT NULL DEFAULT 'none',
  capture_group INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  built_in INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE ai_providers (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key_enc TEXT NOT NULL,
  model TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 100,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, response_language TEXT NOT NULL DEFAULT 'zh-CN', timeout_ms INTEGER NOT NULL DEFAULT 60000, analysis_count INTEGER NOT NULL DEFAULT 0, success_count INTEGER NOT NULL DEFAULT 0, failure_count INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0, total_tokens INTEGER NOT NULL DEFAULT 0, stats_updated_at TEXT, config_version INTEGER NOT NULL DEFAULT 1, probe_seq INTEGER NOT NULL DEFAULT 0, last_test_status TEXT, last_test_at TEXT, last_test_error TEXT, last_test_config_version INTEGER, last_test_latency_ms INTEGER, proxy_mode TEXT NOT NULL DEFAULT 'inherit', proxy_url TEXT);
--> statement-breakpoint
CREATE TABLE ai_failures (
  id TEXT PRIMARY KEY NOT NULL,
  provider_id TEXT,
  provider_name TEXT NOT NULL,
  model TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  event_id TEXT,
  source_key TEXT,
  http_status INTEGER,
  latency_ms INTEGER NOT NULL,
  error TEXT NOT NULL DEFAULT '',
  prompt_enc TEXT NOT NULL,
  response_enc TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE routing_rules (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 100,
  stop_on_match INTEGER NOT NULL DEFAULT 1,
  conditions_json TEXT NOT NULL DEFAULT '{}',
  ai_policy TEXT NOT NULL DEFAULT 'inherit',
  ai_failure_fallback TEXT NOT NULL DEFAULT 'forward_original',
  target_channel_alias TEXT NOT NULL,
  message_template TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, mode TEXT NOT NULL DEFAULT 'ai_organize', content_preset TEXT NOT NULL DEFAULT 'custom', target_channel_aliases_json TEXT, version INTEGER NOT NULL DEFAULT 1, ai_failure_fallback_explicit INTEGER NOT NULL DEFAULT 0, push_locale TEXT NOT NULL DEFAULT 'inherit');
--> statement-breakpoint
CREATE TABLE event_audits (
  id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  source_type TEXT,
  origin TEXT NOT NULL,
  status TEXT NOT NULL,
  ai_status TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  stage_ingress_json TEXT NOT NULL,
  stage_normalized_json TEXT NOT NULL,
  stage_redaction_json TEXT NOT NULL,
  stage_ai_json TEXT NOT NULL,
  stage_routing_json TEXT NOT NULL,
  raw_payload_enc TEXT,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE mail_accounts (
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
, proxy_mode TEXT NOT NULL DEFAULT 'inherit', proxy_url TEXT, last_error_code TEXT);
--> statement-breakpoint
CREATE TABLE mailbox_cursors (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES mail_accounts (id) ON DELETE CASCADE,
  folder TEXT NOT NULL,
  uid_validity INTEGER NOT NULL,
  last_uid INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE push_outbox (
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
, dispatch_attempt INTEGER NOT NULL DEFAULT 0, hub_status TEXT, hub_status_reason TEXT, hub_routes_json TEXT, hub_updated_at TEXT, hub_attempt INTEGER);
--> statement-breakpoint
CREATE TABLE poll_logs (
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
, error_code TEXT);
--> statement-breakpoint
CREATE TABLE mail_collector_system_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE provider_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  provider_type TEXT NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL DEFAULT '{}',
  secret_enc TEXT NOT NULL,
  proxy_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, proxy_mode TEXT NOT NULL DEFAULT 'inherit');
--> statement-breakpoint
CREATE TABLE channel_aliases (
  id TEXT PRIMARY KEY NOT NULL,
  alias TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  description TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, kind TEXT NOT NULL DEFAULT 'auto');
--> statement-breakpoint
CREATE TABLE channel_bindings (
  id TEXT PRIMARY KEY NOT NULL,
  channel_alias_id TEXT NOT NULL REFERENCES channel_aliases(id) ON DELETE CASCADE,
  provider_account_id TEXT NOT NULL REFERENCES provider_accounts(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_label TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, chat_kind TEXT NOT NULL DEFAULT 'auto');
--> statement-breakpoint
CREATE TABLE delivery_jobs (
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
CREATE TABLE quota_counters (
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
CREATE TABLE chat_gateway_system_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX idx_ai_failures_created ON ai_failures (created_at);
--> statement-breakpoint
CREATE INDEX idx_ai_failures_expiry ON ai_failures (expires_at);
--> statement-breakpoint
CREATE INDEX idx_ai_failures_provider ON ai_failures (provider_id, created_at);
--> statement-breakpoint
CREATE INDEX idx_ai_failures_status ON ai_failures (status, created_at);
--> statement-breakpoint
CREATE INDEX idx_ai_providers_enabled ON ai_providers (enabled);
--> statement-breakpoint
CREATE INDEX idx_ai_providers_priority ON ai_providers (priority);
--> statement-breakpoint
CREATE INDEX idx_channel_bindings_account ON channel_bindings (provider_account_id);
--> statement-breakpoint
CREATE INDEX idx_channel_bindings_alias ON channel_bindings (channel_alias_id);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_channel_bindings_tuple
  ON channel_bindings (channel_alias_id, provider_account_id, target_type, target_id);
--> statement-breakpoint
CREATE INDEX idx_dedup_keys_expires ON dedup_keys (expires_at);
--> statement-breakpoint
CREATE INDEX idx_delivery_jobs_account ON delivery_jobs (provider_account_id);
--> statement-breakpoint
CREATE INDEX idx_delivery_jobs_created ON delivery_jobs (created_at);
--> statement-breakpoint
CREATE INDEX idx_delivery_jobs_due ON delivery_jobs (status, next_attempt_at);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_delivery_jobs_dispatch_binding
  ON delivery_jobs (dispatch_id, binding_id);
--> statement-breakpoint
CREATE INDEX idx_event_audits_ai_status ON event_audits (ai_status, created_at);
--> statement-breakpoint
CREATE INDEX idx_event_audits_created ON event_audits (created_at);
--> statement-breakpoint
CREATE INDEX idx_event_audits_source ON event_audits (source_key, created_at);
--> statement-breakpoint
CREATE INDEX idx_event_audits_status ON event_audits (status, created_at);
--> statement-breakpoint
CREATE INDEX idx_mail_accounts_enabled ON mail_accounts (enabled);
--> statement-breakpoint
CREATE INDEX idx_mail_body_expiry ON mail_body_claims (expires_at);
--> statement-breakpoint
CREATE INDEX idx_mailbox_cursors_account ON mailbox_cursors (account_id);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_mailbox_cursors_account_folder
  ON mailbox_cursors (account_id, folder);
--> statement-breakpoint
CREATE INDEX idx_poll_logs_account_started ON poll_logs (account_id, started_at);
--> statement-breakpoint
CREATE INDEX idx_poll_logs_started ON poll_logs (started_at);
--> statement-breakpoint
CREATE INDEX idx_provider_accounts_type ON provider_accounts (provider_type);
--> statement-breakpoint
CREATE INDEX idx_push_outbox_created ON push_outbox (created_at);
--> statement-breakpoint
CREATE INDEX idx_push_outbox_due ON push_outbox (status, next_attempt_at);
--> statement-breakpoint
CREATE INDEX idx_push_outbox_hub_status ON push_outbox (hub_status);
--> statement-breakpoint
CREATE INDEX idx_push_outbox_source ON push_outbox (source_key);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_push_outbox_idempotency_key
  ON push_outbox (idempotency_key);
--> statement-breakpoint
CREATE INDEX idx_quota_counters_date ON quota_counters (quota_date);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_quota_counters_key
  ON quota_counters (provider_account_id, target_type, target_id, quota_date);
--> statement-breakpoint
CREATE INDEX idx_redaction_rules_enabled ON redaction_rules (enabled);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_redaction_rules_key ON redaction_rules (key);
--> statement-breakpoint
CREATE INDEX idx_routing_rules_order ON routing_rules (enabled, priority);
--> statement-breakpoint
CREATE INDEX idx_sources_enabled ON sources (enabled);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_sources_key ON sources (key);
