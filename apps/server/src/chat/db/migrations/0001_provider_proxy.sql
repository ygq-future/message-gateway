ALTER TABLE provider_accounts ADD COLUMN proxy_mode TEXT NOT NULL DEFAULT 'inherit';
--> statement-breakpoint
UPDATE provider_accounts
SET proxy_mode = 'custom'
WHERE proxy_url IS NOT NULL AND trim(proxy_url) <> '';
