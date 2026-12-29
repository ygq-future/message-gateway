ALTER TABLE poll_logs ADD COLUMN trigger TEXT;
--> statement-breakpoint
ALTER TABLE poll_logs ADD COLUMN connection_reused INTEGER;
--> statement-breakpoint
ALTER TABLE poll_logs ADD COLUMN connect_ms INTEGER;
--> statement-breakpoint
ALTER TABLE poll_logs ADD COLUMN open_folder_ms INTEGER;
--> statement-breakpoint
ALTER TABLE poll_logs ADD COLUMN fetch_ms INTEGER;
--> statement-breakpoint
ALTER TABLE poll_logs ADD COLUMN parse_ms INTEGER;
--> statement-breakpoint
ALTER TABLE poll_logs ADD COLUMN persist_ms INTEGER;
--> statement-breakpoint
ALTER TABLE poll_logs ADD COLUMN messages_json TEXT;
--> statement-breakpoint
ALTER TABLE push_outbox ADD COLUMN poll_log_id TEXT;
--> statement-breakpoint
CREATE INDEX idx_push_outbox_poll_log ON push_outbox (poll_log_id);
--> statement-breakpoint
ALTER TABLE delivery_jobs ADD COLUMN last_attempt_started_at TEXT;
--> statement-breakpoint
ALTER TABLE delivery_jobs ADD COLUMN last_attempt_duration_ms INTEGER;
--> statement-breakpoint
ALTER TABLE delivery_jobs ADD COLUMN queue_wait_ms INTEGER;
--> statement-breakpoint
ALTER TABLE delivery_jobs ADD COLUMN total_duration_ms INTEGER;
