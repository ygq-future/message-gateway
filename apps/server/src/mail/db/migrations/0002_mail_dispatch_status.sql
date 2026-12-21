ALTER TABLE push_outbox ADD COLUMN dispatch_attempt INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE push_outbox ADD COLUMN hub_status TEXT;
--> statement-breakpoint
ALTER TABLE push_outbox ADD COLUMN hub_status_reason TEXT;
--> statement-breakpoint
ALTER TABLE push_outbox ADD COLUMN hub_routes_json TEXT;
--> statement-breakpoint
ALTER TABLE push_outbox ADD COLUMN hub_updated_at TEXT;
--> statement-breakpoint
ALTER TABLE push_outbox ADD COLUMN hub_attempt INTEGER;
--> statement-breakpoint
CREATE INDEX idx_push_outbox_hub_status ON push_outbox (hub_status);
