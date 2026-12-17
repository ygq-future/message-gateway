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
CREATE TABLE IF NOT EXISTS system_settings (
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
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS redaction_rules (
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
CREATE UNIQUE INDEX IF NOT EXISTS uq_redaction_rules_key ON redaction_rules (key);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_redaction_rules_enabled ON redaction_rules (enabled);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ai_providers (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key_enc TEXT NOT NULL,
  model TEXT NOT NULL,
  timeout_ms INTEGER NOT NULL DEFAULT 8000,
  priority INTEGER NOT NULL DEFAULT 100,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_ai_providers_enabled ON ai_providers (enabled);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_ai_providers_priority ON ai_providers (priority);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS routing_rules (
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
  mask_push_content INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_routing_rules_order ON routing_rules (enabled, priority);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS event_audits (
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
  raw_payload_expires_at INTEGER,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_event_audits_created ON event_audits (created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_event_audits_source ON event_audits (source_key, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_event_audits_status ON event_audits (status, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_event_audits_ai_status ON event_audits (ai_status, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_event_audits_raw_expiry ON event_audits (raw_payload_expires_at);
--> statement-breakpoint
-- Keep the original encrypted configuration available for recovery outside the public ingress table.
CREATE TABLE archived_mail_sources AS
SELECT * FROM sources WHERE adapter_type = 'mail_collector';
--> statement-breakpoint
INSERT OR IGNORE INTO system_settings (key, value_json, updated_at)
SELECT 'internalMail.sourceRetention', json_group_object(key, raw_retention_days),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM archived_mail_sources
WHERE retain_raw_payload = 1
HAVING COUNT(*) > 0;
--> statement-breakpoint
DELETE FROM sources WHERE adapter_type = 'mail_collector';
--> statement-breakpoint
CREATE TABLE mail_body_claims (
  key TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX idx_mail_body_expiry ON mail_body_claims (expires_at);
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN response_language TEXT NOT NULL DEFAULT 'zh-CN';
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN timeout_mode TEXT NOT NULL DEFAULT 'auto';
--> statement-breakpoint
ALTER TABLE ai_providers RENAME COLUMN timeout_ms TO previous_timeout_ms;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN timeout_ms INTEGER NOT NULL DEFAULT 600000;
--> statement-breakpoint
UPDATE ai_providers SET timeout_ms = previous_timeout_ms, timeout_mode = 'manual' WHERE previous_timeout_ms <> 8000;
--> statement-breakpoint
ALTER TABLE ai_providers DROP COLUMN previous_timeout_ms;
--> statement-breakpoint
ALTER TABLE routing_rules ADD COLUMN mode TEXT NOT NULL DEFAULT 'ai_organize';
--> statement-breakpoint
ALTER TABLE routing_rules ADD COLUMN content_preset TEXT NOT NULL DEFAULT 'custom';
--> statement-breakpoint
UPDATE routing_rules SET mode = CASE ai_policy WHEN 'skip_fast_path' THEN 'direct' ELSE 'ai_filter' END;
--> statement-breakpoint
CREATE TABLE mail_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  source_key TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  payload_enc TEXT,
  received_at TEXT NOT NULL,
  content_type TEXT,
  headers_enc TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  audit_id TEXT,
  hub_status TEXT,
  hub_status_reason TEXT,
  routes_json TEXT NOT NULL DEFAULT '[]',
  callback_status TEXT NOT NULL DEFAULT 'pending',
  callback_attempt_count INTEGER NOT NULL DEFAULT 0,
  callback_next_attempt_at INTEGER,
  callback_last_error TEXT,
  callback_completed_at INTEGER
);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_mail_jobs_event_attempt ON mail_jobs (event_id, attempt);
--> statement-breakpoint
CREATE INDEX idx_mail_jobs_claim ON mail_jobs (status, next_attempt_at);
--> statement-breakpoint
CREATE INDEX idx_mail_jobs_callback ON mail_jobs (callback_status, callback_next_attempt_at);
--> statement-breakpoint
CREATE INDEX idx_mail_jobs_event ON mail_jobs (event_id, created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS redaction_mappings (
  id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL,
  audit_id TEXT,
  source_key TEXT NOT NULL,
  field TEXT NOT NULL,
  placeholder TEXT NOT NULL,
  placeholder_type TEXT NOT NULL,
  rule_id TEXT NOT NULL DEFAULT '',
  rule_key TEXT NOT NULL DEFAULT '',
  span_start INTEGER NOT NULL DEFAULT -1,
  span_end INTEGER NOT NULL DEFAULT -1,
  context TEXT NOT NULL DEFAULT '',
  value_enc TEXT NOT NULL,
  restoration_status TEXT NOT NULL DEFAULT 'not_applied',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_redaction_mappings_event ON redaction_mappings (event_id, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_redaction_mappings_created ON redaction_mappings (created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_redaction_mappings_expiry ON redaction_mappings (expires_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_redaction_mappings_placeholder ON redaction_mappings (placeholder);
--> statement-breakpoint
ALTER TABLE ai_providers RENAME COLUMN timeout_ms TO previous_timeout_ms;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN timeout_ms INTEGER NOT NULL DEFAULT 60000;
--> statement-breakpoint
UPDATE ai_providers SET timeout_ms = previous_timeout_ms WHERE timeout_mode = 'manual';
--> statement-breakpoint
ALTER TABLE ai_providers DROP COLUMN previous_timeout_ms;
--> statement-breakpoint
ALTER TABLE ai_providers DROP COLUMN timeout_mode;
--> statement-breakpoint
ALTER TABLE routing_rules DROP COLUMN mask_push_content;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN analysis_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN success_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN prompt_tokens INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN completion_tokens INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN total_tokens INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN stats_updated_at TEXT;
--> statement-breakpoint
WITH requests AS (
  SELECT created_at,
    json_extract(stage_ai_json, '$.providerId') AS provider,
    json_extract(stage_ai_json, '$.status') AS outcome,
    coalesce(json_extract(stage_ai_json, '$.tokenUsage.promptTokens'), 0) AS prompt,
    coalesce(json_extract(stage_ai_json, '$.tokenUsage.completionTokens'), 0) AS completion,
    json_extract(stage_ai_json, '$.tokenUsage.totalTokens') AS total
  FROM event_audits
  WHERE json_valid(stage_ai_json) AND json_extract(stage_ai_json, '$.externalRequestMade') = 1
), usage AS (
  SELECT provider, count(*) AS analyses, sum(outcome = 'ok') AS successes,
    sum(prompt) AS prompts, sum(completion) AS completions,
    sum(coalesce(total, prompt + completion)) AS tokens,
    strftime('%Y-%m-%dT%H:%M:%fZ', max(created_at) / 1000.0, 'unixepoch') AS last_request
  FROM requests
  WHERE outcome IN ('ok', 'timeout', 'http_error', 'request_error', 'parse_error', 'corrupted_placeholder')
  GROUP BY provider
)
UPDATE ai_providers SET
  analysis_count = usage.analyses,
  success_count = usage.successes,
  failure_count = usage.analyses - usage.successes,
  prompt_tokens = usage.prompts,
  completion_tokens = usage.completions,
  total_tokens = usage.tokens,
  stats_updated_at = usage.last_request
FROM usage WHERE ai_providers.id = usage.provider;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ai_failures (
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
CREATE INDEX IF NOT EXISTS idx_ai_failures_created ON ai_failures (created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_ai_failures_expiry ON ai_failures (expires_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_ai_failures_provider ON ai_failures (provider_id, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_ai_failures_status ON ai_failures (status, created_at);
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN config_version INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN probe_seq INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN last_test_status TEXT;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN last_test_at TEXT;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN last_test_error TEXT;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN last_test_config_version INTEGER;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN last_test_latency_ms INTEGER;
--> statement-breakpoint
ALTER TABLE routing_rules ADD COLUMN target_channel_aliases_json TEXT;
--> statement-breakpoint
ALTER TABLE routing_rules ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE routing_rules ADD COLUMN ai_failure_fallback_explicit INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS source_notification_states (
  source_ref TEXT PRIMARY KEY NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  paused_at TEXT,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
