import { buildEmbeddedMigrations, openSqliteDatabase, type SqliteDatabaseHandle } from '@mg/shared';
import initSql from './migrations/0000_init.sql' with { type: 'text' };
import mailProxySql from './migrations/0001_mail_proxy.sql' with { type: 'text' };
import mailDispatchStatusSql from './migrations/0002_mail_dispatch_status.sql' with { type: 'text' };
import journal from './migrations/meta/_journal.json';
import { mailCollectorSchema, type MailCollectorSchema } from './schema';

export const MAIL_COLLECTOR_MIGRATIONS_TABLE = '__drizzle_migrations_mail_collector';

export const MAIL_COLLECTOR_MIGRATIONS = buildEmbeddedMigrations(journal, {
  '0000_init': initSql,
  '0001_mail_proxy': mailProxySql,
  '0002_mail_dispatch_status': mailDispatchStatusSql,
});

export type MailCollectorDbHandle = SqliteDatabaseHandle<MailCollectorSchema>;

export function openMailCollectorDatabase(dbPath: string): MailCollectorDbHandle {
  return openSqliteDatabase({
    path: dbPath,
    schema: mailCollectorSchema,
    migrations: {
      migrations: MAIL_COLLECTOR_MIGRATIONS,
      migrationsTable: MAIL_COLLECTOR_MIGRATIONS_TABLE,
    },
  });
}

export * from './schema';
