import { buildEmbeddedMigrations, openSqliteDatabase, type SqliteDatabaseHandle } from '@mg/shared';
import initSql from './migrations/0000_init.sql' with { type: 'text' };
import redactionAiSql from './migrations/0001_redaction_ai.sql' with { type: 'text' };
import routingAuditSql from './migrations/0002_routing_audit.sql' with { type: 'text' };
import internalMailSourcesSql from './migrations/0003_internal_mail_sources.sql' with { type: 'text' };
import mailBodyClaimsSql from './migrations/0004_mail_body_claims.sql' with { type: 'text' };
import journal from './migrations/meta/_journal.json';
import {
  aiProviders,
  dedupKeys,
  mailBodyClaims,
  eventAudits,
  redactionRules,
  routingRules,
  sources,
  systemSettings,
} from './schema';

export const WEBHOOK_HUB_MIGRATIONS = buildEmbeddedMigrations(journal, {
  '0000_init': initSql,
  '0001_redaction_ai': redactionAiSql,
  '0002_routing_audit': routingAuditSql,
  '0003_internal_mail_sources': internalMailSourcesSql,
  '0004_mail_body_claims': mailBodyClaimsSql,
});

export const webhookHubSchema = {
  sources,
  systemSettings,
  dedupKeys,
  mailBodyClaims,
  redactionRules,
  aiProviders,
  routingRules,
  eventAudits,
};

export type WebhookHubSchema = typeof webhookHubSchema;
export type WebhookHubDbHandle = SqliteDatabaseHandle<WebhookHubSchema>;

export function openWebhookHubDatabase(dbPath: string): WebhookHubDbHandle {
  return openSqliteDatabase({
    path: dbPath,
    schema: webhookHubSchema,
    migrations: {
      migrations: WEBHOOK_HUB_MIGRATIONS,
    },
  });
}

export * from './schema';
