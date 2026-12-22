import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'bun:test';
import { asc, eq } from 'drizzle-orm';
import { openSqliteDatabase, type SqliteDatabaseHandle } from '@mg/shared';
import {
  openWebhookHubDatabase,
  WEBHOOK_HUB_MIGRATIONS,
  WEBHOOK_HUB_MIGRATIONS_TABLE,
} from '../../src/db';
import { sources, systemSettings } from '../../src/db/schema';
import { getMessageRetentionDays } from '../../src/settings';
import { listAiProviders } from '../../src/ai/providers';
import { listRoutingRules } from '../../src/routing/store';

const tempDatabases: string[] = [];

function createTempDbPath(): string {
  const file = path.join(os.tmpdir(), `mg-hub-migrate-${crypto.randomUUID()}.db`);
  tempDatabases.push(file);
  return file;
}

afterAll(() => {
  // Drizzle statements can stay reachable until the test stack has unwound on Windows.
  if (process.platform === 'win32') Bun.gc(true);
  for (const file of tempDatabases.splice(0)) {
    for (const suffix of ['', '-shm', '-wal']) rmSync(file + suffix, { force: true });
  }
});

function insertSource(
  handle: Pick<SqliteDatabaseHandle, 'client'>,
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
  it('removes legacy mail adapter sources and consolidates retention settings', () => {
    const dbPath = createTempDbPath();
    const legacy = openSqliteDatabase({
      path: dbPath,
      migrations: {
        migrations: WEBHOOK_HUB_MIGRATIONS.slice(0, 3),
        migrationsTable: WEBHOOK_HUB_MIGRATIONS_TABLE,
      },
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
      legacy.client
        .query(
          `INSERT INTO webhook_hub_system_settings (key, value_json, updated_at)
           VALUES ('audit.retentionDays', '90', '2026-12-12T00:00:00.000Z')`,
        )
        .run();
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
      expect(values['internalMail.sourceRetention']).toBeUndefined();
      expect(values['internalMail.retainRawPayload']).toBeUndefined();
      expect(values['internalMail.rawRetentionDays']).toBeUndefined();
      expect(values['audit.retentionDays']).toBeUndefined();
      expect(values['message.retentionDays']).toBe(90);
      expect(getMessageRetentionDays(runtime)).toBe(90);
      expect(runtime.client.query('SELECT key FROM archived_mail_sources').all()).toEqual([
        { key: 'legacy-mail' },
      ]);
      const sourceColumns = runtime.client
        .query<{ name: string }, []>('PRAGMA table_info(sources)')
        .all()
        .map((row) => row.name);
      expect(sourceColumns).not.toContain('retain_raw_payload');
      expect(sourceColumns).not.toContain('raw_retention_days');
      const auditColumns = runtime.client
        .query<{ name: string }, []>('PRAGMA table_info(event_audits)')
        .all()
        .map((row) => row.name);
      expect(auditColumns).not.toContain('raw_payload_expires_at');
      expect(
        runtime.db.select().from(sources).where(eq(sources.key, 'mail-collector')).get()?.id,
      ).toBe('external-mail');
    } finally {
      runtime.close();
    }
  });
});

it('upgrades the 8s default while preserving custom analysis deadlines across restarts', () => {
  const dbPath = createTempDbPath();
  const legacy = openSqliteDatabase({
    path: dbPath,
    migrations: {
      migrations: WEBHOOK_HUB_MIGRATIONS.slice(0, 5),
      migrationsTable: WEBHOOK_HUB_MIGRATIONS_TABLE,
    },
  });
  try {
    legacy.client.run(`INSERT INTO ai_providers
      (id, name, base_url, api_key_enc, model, timeout_ms, priority, created_at, updated_at)
      VALUES ('one', 'auto', 'https://example.com', 'sealed', 'a', 8000, 1, '2026-12-13', '2026-12-13'),
             ('two', 'manual', 'https://example.com', 'sealed', 'b', 42000, 2, '2026-12-13', '2026-12-13')`);
  } finally {
    legacy.close();
  }
  for (let open = 0; open < 2; open++) {
    const hub = openWebhookHubDatabase(dbPath);
    try {
      expect(listAiProviders(hub)).toMatchObject([
        { id: 'one', timeoutMs: 60000, responseLanguage: 'zh-CN' },
        { id: 'two', timeoutMs: 42000, responseLanguage: 'zh-CN' },
      ]);
    } finally {
      hub.close();
    }
  }
});

it('keeps the notification policy and template of pre-existing routes', () => {
  const dbPath = createTempDbPath();
  const legacy = openSqliteDatabase({
    path: dbPath,
    migrations: {
      migrations: WEBHOOK_HUB_MIGRATIONS.slice(0, 5),
      migrationsTable: WEBHOOK_HUB_MIGRATIONS_TABLE,
    },
  });
  try {
    legacy.client.run(`INSERT INTO routing_rules
      (id, name, ai_policy, priority, target_channel_alias, message_template, created_at, updated_at)
      VALUES ('a', 'OTP', 'skip_fast_path', 1, 'alerts', '{{event.content}}', '2026-12-13', '2026-12-13'),
             ('b', 'News', 'force_on', 2, 'news', '{{ai.summary}}', '2026-12-13', '2026-12-13')`);
  } finally {
    legacy.close();
  }
  const hub = openWebhookHubDatabase(dbPath);
  try {
    expect(listRoutingRules(hub)).toMatchObject([
      { id: 'a', mode: 'direct', contentPreset: 'custom', messageTemplate: '{{event.content}}' },
      { id: 'b', mode: 'ai_filter', contentPreset: 'custom', messageTemplate: '{{ai.summary}}' },
    ]);
  } finally {
    hub.close();
  }
});

it('drops the retired push-masking column while keeping existing routes', () => {
  const dbPath = createTempDbPath();
  const legacy = openSqliteDatabase({
    path: dbPath,
    migrations: {
      migrations: WEBHOOK_HUB_MIGRATIONS.slice(0, 3),
      migrationsTable: WEBHOOK_HUB_MIGRATIONS_TABLE,
    },
  });
  try {
    legacy.client.run(`INSERT INTO routing_rules
      (id, name, priority, target_channel_alias, message_template, mask_push_content,
       created_at, updated_at)
      VALUES ('masked', 'Masked', 1, 'alerts', '{{event.content}}', 1, '2026-12-13', '2026-12-13')`);
  } finally {
    legacy.close();
  }
  const hub = openWebhookHubDatabase(dbPath);
  try {
    const columns = hub.client
      .query<{ name: string }, []>("SELECT name FROM pragma_table_info('routing_rules')")
      .all();
    expect(columns.map((column) => column.name)).not.toContain('mask_push_content');
    expect(listRoutingRules(hub)).toMatchObject([
      { id: 'masked', name: 'Masked', messageTemplate: '{{event.content}}' },
    ]);
  } finally {
    hub.close();
  }
});

it('backfills archived mail sources on legacy databases', () => {
  const dbPath = createTempDbPath();
  const legacy = openWebhookHubDatabase(dbPath);
  try {
    legacy.client.run('DROP TABLE archived_mail_sources');
    legacy.client
      .query(
        `INSERT INTO sources (
          id, key, name, enabled, source_type, mode, auth_type, auth_config_json, secret_enc,
          trusted_internal, adapter_type, adapter_config_json, rate_limit_json,
          dedup_window_seconds, dedup_header_name, reply_config_json, created_at, updated_at
        ) VALUES ('archived', 'legacy-mail', 'legacy-mail', 1, 'webhook', 'pipeline', 'none', '{}',
          NULL, 1, 'mail_collector', '{}', '{}', 300, NULL, '{}',
          '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z')`,
      )
      .run();
  } finally {
    legacy.close();
  }
  const hub = openWebhookHubDatabase(dbPath);
  try {
    expect(hub.client.query('SELECT id FROM archived_mail_sources').all()).toEqual([
      { id: 'archived' },
    ]);
    expect(hub.db.select().from(sources).all()).toEqual([]);
    expect(hub.db.select().from(systemSettings).all()).toEqual([]);
    expect(
      hub.client
        .query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='redaction_mappings'")
        .get(),
    ).toBeNull();
  } finally {
    hub.close();
  }
});

it('attributes retained AI requests once and keeps counters after audit cleanup', () => {
  const dbPath = createTempDbPath();
  const legacy = openSqliteDatabase({
    path: dbPath,
    migrations: {
      migrations: WEBHOOK_HUB_MIGRATIONS.slice(0, 10),
      migrationsTable: WEBHOOK_HUB_MIGRATIONS_TABLE,
    },
  });
  try {
    legacy.client.run(`INSERT INTO ai_providers
      (id, name, base_url, api_key_enc, model, created_at, updated_at)
      VALUES ('a', 'First', 'https://example.org', 'sealed', 'a', '2026-12-13', '2026-12-13'),
             ('b', 'Second', 'https://example.org', 'sealed', 'b', '2026-12-13', '2026-12-13')`);
    const insert = legacy.client.query(`INSERT INTO event_audits
      (id, event_id, source_key, origin, status, ai_status, occurred_at, received_at,
       stage_ingress_json, stage_normalized_json, stage_redaction_json, stage_ai_json,
       stage_routing_json, created_at)
      VALUES (?, 'event', 'mail', 'internal', 'dispatched', 'ok', '2026-12-13', '2026-12-13',
              '{}', '{}', '{}', ?, '{}', 1797120000000)`);
    const first = {
      providerId: 'a',
      externalRequestMade: true,
      status: 'ok',
      tokenUsage: { totalTokens: 15 },
    };
    insert.run('one', JSON.stringify(first));
    insert.run(
      'two',
      JSON.stringify({ providerId: 'b', externalRequestMade: true, status: 'timeout' }),
    );
    insert.run(
      'split',
      JSON.stringify({ ...first, tokenUsage: { promptTokens: 2, completionTokens: 3 } }),
    );
    insert.run('three', JSON.stringify({ ...first, externalRequestMade: false }));
  } finally {
    legacy.close();
  }
  for (let open = 0; open < 2; open++) {
    const hub = openWebhookHubDatabase(dbPath);
    try {
      expect(
        hub.client
          .query(
            'SELECT id, analysis_count, success_count, failure_count, total_tokens FROM ai_providers ORDER BY id',
          )
          .all(),
      ).toEqual([
        { id: 'a', analysis_count: 2, success_count: 2, failure_count: 0, total_tokens: 20 },
        { id: 'b', analysis_count: 1, success_count: 0, failure_count: 1, total_tokens: 0 },
      ]);
      hub.client.run('DELETE FROM event_audits');
    } finally {
      hub.close();
    }
  }
});
