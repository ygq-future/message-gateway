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
