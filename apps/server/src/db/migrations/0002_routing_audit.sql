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
