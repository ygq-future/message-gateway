import { buildEmbeddedMigrations, openSqliteDatabase, type SqliteDatabaseHandle } from '@mg/shared';
import initSql from './migrations/0000_init.sql' with { type: 'text' };
import redactionAiSql from './migrations/0001_redaction_ai.sql' with { type: 'text' };
import routingAuditSql from './migrations/0002_routing_audit.sql' with { type: 'text' };
import internalMailSourcesSql from './migrations/0003_internal_mail_sources.sql' with { type: 'text' };
import mailBodyClaimsSql from './migrations/0004_mail_body_claims.sql' with { type: 'text' };
import notificationPreferencesSql from './migrations/0005_notification_preferences.sql' with { type: 'text' };
import mailJobsSql from './migrations/0006_mail_jobs.sql' with { type: 'text' };
import redactionHistorySql from './migrations/0007_redaction_history.sql' with { type: 'text' };
import responseTimeoutSql from './migrations/0008_response_timeout.sql' with { type: 'text' };
import dropPushMaskingSql from './migrations/0009_drop_push_masking.sql' with { type: 'text' };
import aiProviderUsageSql from './migrations/0010_ai_provider_usage.sql' with { type: 'text' };
import aiFailureHistorySql from './migrations/0011_ai_failure_history.sql' with { type: 'text' };
import personalNotificationsSql from './migrations/0012_personal_notifications.sql' with { type: 'text' };
import routingPushLocaleSql from './migrations/0013_routing_push_locale.sql' with { type: 'text' };
import aiProviderProxySql from './migrations/0014_ai_provider_proxy.sql' with { type: 'text' };
import dropRedactionMappingsSql from './migrations/0015_drop_redaction_mappings.sql' with { type: 'text' };
import messageRetentionCleanupSql from './migrations/0016_message_retention_cleanup.sql' with { type: 'text' };
import journal from './migrations/meta/_journal.json';
import { aiFailures } from './ai-failures-schema';
import {
  aiProviders,
  dedupKeys,
  mailBodyClaims,
  eventAudits,
  redactionRules,
  routingRules,
  sourceNotificationStates,
  sources,
  systemSettings,
} from './schema';

export const WEBHOOK_HUB_MIGRATIONS_TABLE = '__drizzle_migrations_webhook_hub';

export const WEBHOOK_HUB_MIGRATIONS = buildEmbeddedMigrations(journal, {
  '0000_init': initSql,
  '0001_redaction_ai': redactionAiSql,
  '0002_routing_audit': routingAuditSql,
  '0003_internal_mail_sources': internalMailSourcesSql,
  '0004_mail_body_claims': mailBodyClaimsSql,
  '0005_notification_preferences': notificationPreferencesSql,
  '0006_mail_jobs': mailJobsSql,
  '0007_redaction_history': redactionHistorySql,
  '0008_response_timeout': responseTimeoutSql,
  '0009_drop_push_masking': dropPushMaskingSql,
  '0010_ai_provider_usage': aiProviderUsageSql,
  '0011_ai_failure_history': aiFailureHistorySql,
  '0012_personal_notifications': personalNotificationsSql,
  '0013_routing_push_locale': routingPushLocaleSql,
  '0014_ai_provider_proxy': aiProviderProxySql,
  '0015_drop_redaction_mappings': dropRedactionMappingsSql,
  '0016_message_retention_cleanup': messageRetentionCleanupSql,
});

export const webhookHubSchema = {
  sources,
  systemSettings,
  dedupKeys,
  mailBodyClaims,
  aiFailures,
  redactionRules,
  aiProviders,
  routingRules,
  sourceNotificationStates,
  eventAudits,
};

export type WebhookHubSchema = typeof webhookHubSchema;
export type WebhookHubDbHandle = SqliteDatabaseHandle<WebhookHubSchema>;

/** Backfills the archived mail-source table on installs created before it was added. */
function reconcileAuditSchema({ client }: WebhookHubDbHandle): void {
  const archive = client
    .query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='archived_mail_sources'")
    .get();
  if (archive) return;
  client
    .transaction(() => {
      client.run(
        `CREATE TABLE archived_mail_sources AS
         SELECT * FROM sources WHERE adapter_type = 'mail_collector'`,
      );
      client.run(`DELETE FROM sources WHERE adapter_type = 'mail_collector'`);
    })
    .immediate();
}

export function openWebhookHubDatabase(dbPath: string): WebhookHubDbHandle {
  const handle = openSqliteDatabase({
    path: dbPath,
    schema: webhookHubSchema,
    migrations: {
      migrations: WEBHOOK_HUB_MIGRATIONS,
      migrationsTable: WEBHOOK_HUB_MIGRATIONS_TABLE,
    },
  });
  try {
    reconcileAuditSchema(handle);
  } catch (err) {
    handle.close();
    throw err;
  }
  return handle;
}

export * from './schema';
export * from './ai-failures-schema';
