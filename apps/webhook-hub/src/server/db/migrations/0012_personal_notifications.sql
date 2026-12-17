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
