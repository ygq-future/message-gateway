-- Keep the original encrypted configuration available for recovery outside the public ingress table.
CREATE TABLE archived_mail_sources AS
SELECT * FROM sources WHERE adapter_type = 'mail_collector';
--> statement-breakpoint
INSERT OR IGNORE INTO webhook_hub_system_settings (key, value_json, updated_at)
SELECT 'internalMail.sourceRetention', json_group_object(key, raw_retention_days),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM archived_mail_sources
WHERE retain_raw_payload = 1
HAVING COUNT(*) > 0;
--> statement-breakpoint
DELETE FROM sources WHERE adapter_type = 'mail_collector';
