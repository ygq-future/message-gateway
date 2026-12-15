ALTER TABLE ai_providers ADD COLUMN response_language TEXT NOT NULL DEFAULT 'zh-CN';
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN timeout_mode TEXT NOT NULL DEFAULT 'auto';
--> statement-breakpoint
ALTER TABLE ai_providers RENAME COLUMN timeout_ms TO previous_timeout_ms;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN timeout_ms INTEGER NOT NULL DEFAULT 600000;
--> statement-breakpoint
UPDATE ai_providers SET timeout_ms = previous_timeout_ms, timeout_mode = 'manual' WHERE previous_timeout_ms <> 8000;
--> statement-breakpoint
ALTER TABLE ai_providers DROP COLUMN previous_timeout_ms;
--> statement-breakpoint
ALTER TABLE routing_rules ADD COLUMN mode TEXT NOT NULL DEFAULT 'ai_organize';
--> statement-breakpoint
ALTER TABLE routing_rules ADD COLUMN content_preset TEXT NOT NULL DEFAULT 'custom';
--> statement-breakpoint
UPDATE routing_rules SET mode = CASE ai_policy WHEN 'skip_fast_path' THEN 'direct' ELSE 'ai_filter' END;
