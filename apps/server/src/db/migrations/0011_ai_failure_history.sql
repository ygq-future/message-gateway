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
