ALTER TABLE ai_providers ADD COLUMN proxy_mode TEXT NOT NULL DEFAULT 'inherit';
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN proxy_url TEXT;
