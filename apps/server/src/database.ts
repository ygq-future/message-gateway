import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createSqliteSchemaView, type RuntimeSecrets } from '@mg/shared';
import { chatGatewaySchema, type ChatGatewayDbHandle } from './chat/db';
import { openWebhookHubDatabase, type WebhookHubDbHandle } from './db';
import { mailCollectorSchema, type MailCollectorDbHandle } from './mail/db';

export const UNIFIED_DATABASE_FILENAME = 'message-gateway.db';

export interface AppDatabaseHandle {
  readonly path: string;
  readonly hubDb: WebhookHubDbHandle;
  readonly mailDb: MailCollectorDbHandle;
  readonly chatDb: ChatGatewayDbHandle;
  close(): void;
}

/**
 * Opens the unified SQLite database once, runs the baseline migrations once, and exposes typed
 * Drizzle schema views for the hub, mail, and chat modules over the single shared connection.
 */
export function openAppDatabase(dbPath: string): AppDatabaseHandle {
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const hubDb = openWebhookHubDatabase(dbPath);
  const mailDb = createSqliteSchemaView(hubDb, mailCollectorSchema);
  const chatDb = createSqliteSchemaView(hubDb, chatGatewaySchema);
  let closed = false;
  return {
    path: dbPath,
    hubDb,
    mailDb,
    chatDb,
    close() {
      if (closed) return;
      closed = true;
      hubDb.close();
    },
  };
}

/**
 * Ensures the unified SQLite database exists and is initialized from the single baseline schema.
 */
export function prepareDatabase(secrets: RuntimeSecrets): string {
  const dbPath = path.join(secrets.dataDir, UNIFIED_DATABASE_FILENAME);
  const handle = openAppDatabase(dbPath);
  handle.close();
  return dbPath;
}
