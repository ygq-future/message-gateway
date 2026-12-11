import { buildEmbeddedMigrations, openSqliteDatabase, type SqliteDatabaseHandle } from '@mg/shared';
import initSql from './migrations/0000_init.sql' with { type: 'text' };
import journal from './migrations/meta/_journal.json';
import { dedupKeys, sources, systemSettings } from './schema';

export const WEBHOOK_HUB_MIGRATIONS = buildEmbeddedMigrations(journal, {
  '0000_init': initSql,
});

export const webhookHubSchema = { sources, systemSettings, dedupKeys };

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
