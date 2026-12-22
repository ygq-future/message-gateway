import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { RuntimeSecrets } from '@mg/shared';
import { openWebhookHubDatabase } from './hub-app';

export const UNIFIED_DATABASE_FILENAME = 'message-gateway.db';

/**
 * Ensures the unified SQLite database exists and is initialized from the single baseline schema.
 */
export function prepareDatabase(secrets: RuntimeSecrets): string {
  const dbPath = path.join(secrets.dataDir, UNIFIED_DATABASE_FILENAME);
  mkdirSync(secrets.dataDir, { recursive: true });
  const handle = openWebhookHubDatabase(dbPath);
  handle.close();
  return dbPath;
}
