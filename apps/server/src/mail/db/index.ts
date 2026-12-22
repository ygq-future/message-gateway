import { openSqliteDatabase, type SqliteDatabaseHandle } from '@mg/shared';
import { DATABASE_MIGRATIONS, DATABASE_MIGRATIONS_TABLE } from '../../db';
import { mailCollectorSchema, type MailCollectorSchema } from './schema';

export type MailCollectorDbHandle = SqliteDatabaseHandle<MailCollectorSchema>;

export function openMailCollectorDatabase(dbPath: string): MailCollectorDbHandle {
  return openSqliteDatabase({
    path: dbPath,
    schema: mailCollectorSchema,
    migrations: {
      migrations: DATABASE_MIGRATIONS,
      migrationsTable: DATABASE_MIGRATIONS_TABLE,
    },
  });
}

export * from './schema';
