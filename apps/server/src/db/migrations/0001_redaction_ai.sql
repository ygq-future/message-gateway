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
