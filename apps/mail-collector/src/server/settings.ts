import { eq } from 'drizzle-orm';
import type { MailCollectorDbHandle } from './db';
import { systemSettings } from './db/schema';

export function readSetting(handle: MailCollectorDbHandle, key: string): unknown {
  const row = handle.db.select().from(systemSettings).where(eq(systemSettings.key, key)).get();
  if (!row) return undefined;
  try {
    return JSON.parse(row.valueJson);
  } catch {
    return undefined;
  }
}

export function writeSetting(
  handle: MailCollectorDbHandle,
  key: string,
  value: unknown,
  nowMs: number,
): void {
  const updatedAt = new Date(nowMs).toISOString();
  const valueJson = JSON.stringify(value);
  handle.db
    .insert(systemSettings)
    .values({ key, valueJson, updatedAt })
    .onConflictDoUpdate({ target: systemSettings.key, set: { valueJson, updatedAt } })
    .run();
}
