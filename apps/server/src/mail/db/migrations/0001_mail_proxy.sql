ALTER TABLE mail_accounts ADD COLUMN proxy_mode TEXT NOT NULL DEFAULT 'inherit';
--> statement-breakpoint
ALTER TABLE mail_accounts ADD COLUMN proxy_url TEXT;
--> statement-breakpoint
ALTER TABLE mail_accounts ADD COLUMN last_error_code TEXT;
--> statement-breakpoint
ALTER TABLE poll_logs ADD COLUMN error_code TEXT;
