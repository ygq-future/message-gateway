import { buildEmbeddedMigrations, openSqliteDatabase, type SqliteDatabaseHandle } from '@mg/shared';
import initSql from './migrations/0000_init.sql' with { type: 'text' };
import dropSourceTypeSql from './migrations/0001_drop_sources_source_type.sql' with { type: 'text' };
import pipelineTimingTraceSql from './migrations/0002_pipeline_timing_trace.sql' with { type: 'text' };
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

export const DATABASE_MIGRATIONS_TABLE = '__drizzle_migrations';

export const DATABASE_MIGRATIONS = buildEmbeddedMigrations(journal, {
  '0000_init': initSql,
  '0001_drop_sources_source_type': dropSourceTypeSql,
  '0002_pipeline_timing_trace': pipelineTimingTraceSql,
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

export function openWebhookHubDatabase(dbPath: string): WebhookHubDbHandle {
  return openSqliteDatabase({
    path: dbPath,
    schema: webhookHubSchema,
    migrations: {
      migrations: DATABASE_MIGRATIONS,
      migrationsTable: DATABASE_MIGRATIONS_TABLE,
    },
  });
}

export * from './schema';
export * from './ai-failures-schema';
