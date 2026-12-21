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
