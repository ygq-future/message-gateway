import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import { asc, eq } from 'drizzle-orm';
import { openSqliteDatabase, type SqliteDatabaseHandle } from '@mg/shared';
import { openWebhookHubDatabase, WEBHOOK_HUB_MIGRATIONS } from '../index';
import { sources, systemSettings } from '../schema';
import { getInternalMailRetention, setInternalMailRetention } from '../../settings';

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mg-hub-migrate-'));
  tempDirs.push(dir);
  return path.join(dir, 'webhook-hub.db');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function insertSource(
  handle: SqliteDatabaseHandle,
  input: { id: string; key: string; adapterType: string; retain: boolean; days: number },
): void {
  handle.client
    .query(
      `INSERT INTO sources (
        id, key, name, enabled, source_type, mode, auth_type, auth_config_json, secret_enc,
        trusted_internal, adapter_type, adapter_config_json, rate_limit_json,
        dedup_window_seconds, dedup_header_name, reply_config_json, retain_raw_payload,
        raw_retention_days, created_at, updated_at
      ) VALUES (?, ?, ?, 1, 'webhook', 'pipeline', 'none', '{}', NULL, 1, ?, '{}', '{}', 300,
        NULL, '{}', ?, ?, '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z')`,
    )
    .run(input.id, input.key, input.key, input.adapterType, input.retain ? 1 : 0, input.days);
}

describe('internal mail source migration', () => {
  it('removes legacy mail adapter sources and isolates their retention settings', () => {
    const dbPath = createTempDbPath();
    const legacy = openSqliteDatabase({
      path: dbPath,
      migrations: { migrations: WEBHOOK_HUB_MIGRATIONS.slice(0, 3) },
    });
    try {
      insertSource(legacy, {
        id: 'legacy-mail',
        key: 'legacy-mail',
        adapterType: 'mail_collector',
        retain: true,
        days: 14,
      });
      insertSource(legacy, {
        id: 'external-mail',
        key: 'mail-collector',
        adapterType: 'generic_json',
        retain: false,
        days: 7,
      });
    } finally {
      legacy.close();
    }

    const runtime = openWebhookHubDatabase(dbPath);
    try {
      const remaining = runtime.db.select().from(sources).orderBy(asc(sources.key)).all();
      expect(remaining.map((row) => row.id)).toEqual(['external-mail']);
      expect(remaining[0]?.adapterType).toBe('generic_json');

      const settings = runtime.db.select().from(systemSettings).all();
      const values = Object.fromEntries(
        settings.map((row) => [row.key, JSON.parse(row.valueJson) as unknown]),
      );
      expect(values['internalMail.sourceRetention']).toEqual({ 'legacy-mail': 14 });
      expect(getInternalMailRetention(runtime, 'legacy-mail')).toEqual({
        retainRawPayload: true,
        rawRetentionDays: 14,
      });
      expect(getInternalMailRetention(runtime, 'mail-collector').retainRawPayload).toBe(false);
      expect(getInternalMailRetention(runtime).sourceSpecific).toBe(true);
      setInternalMailRetention(runtime, { retainRawPayload: false, rawRetentionDays: 7 });
      expect(getInternalMailRetention(runtime, 'legacy-mail').retainRawPayload).toBe(false);
      expect(runtime.client.query('SELECT key FROM archived_mail_sources').all()).toEqual([
        { key: 'legacy-mail' },
      ]);
      expect(
        runtime.db.select().from(sources).where(eq(sources.key, 'mail-collector')).get()?.id,
      ).toBe('external-mail');
    } finally {
      runtime.close();
    }
  });
});
