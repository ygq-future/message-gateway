DELETE FROM webhook_hub_system_settings
WHERE key IN ('internalMail.retainRawPayload', 'internalMail.rawRetentionDays', 'internalMail.sourceRetention');
--> statement-breakpoint
UPDATE webhook_hub_system_settings
SET key = 'message.retentionDays'
WHERE key = 'audit.retentionDays'
  AND NOT EXISTS (SELECT 1 FROM webhook_hub_system_settings WHERE key = 'message.retentionDays');
--> statement-breakpoint
DELETE FROM webhook_hub_system_settings WHERE key = 'audit.retentionDays';
--> statement-breakpoint
DROP INDEX IF EXISTS idx_event_audits_raw_expiry;
--> statement-breakpoint
ALTER TABLE event_audits DROP COLUMN raw_payload_expires_at;
--> statement-breakpoint
ALTER TABLE sources DROP COLUMN retain_raw_payload;
--> statement-breakpoint
ALTER TABLE sources DROP COLUMN raw_retention_days;
