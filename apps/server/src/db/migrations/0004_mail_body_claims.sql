CREATE TABLE mail_body_claims (
  key TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX idx_mail_body_expiry ON mail_body_claims (expires_at);
