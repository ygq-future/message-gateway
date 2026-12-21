ALTER TABLE ai_providers RENAME COLUMN timeout_ms TO previous_timeout_ms;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN timeout_ms INTEGER NOT NULL DEFAULT 60000;
--> statement-breakpoint
UPDATE ai_providers SET timeout_ms = previous_timeout_ms WHERE timeout_mode = 'manual';
--> statement-breakpoint
ALTER TABLE ai_providers DROP COLUMN previous_timeout_ms;
--> statement-breakpoint
ALTER TABLE ai_providers DROP COLUMN timeout_mode;
