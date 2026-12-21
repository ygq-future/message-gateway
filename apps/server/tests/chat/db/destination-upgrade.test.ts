import { describe, expect, it } from 'bun:test';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openSqliteDatabase } from '@mg/shared';
import {
  CHAT_GATEWAY_MIGRATIONS,
  CHAT_GATEWAY_MIGRATIONS_TABLE,
  openChatGatewayDatabase,
} from '../../../src/chat/db';

describe('Chat Gateway destination-metadata SQLite upgrade & rollback drill', () => {
  it('upgrades a pre-0002 database preserving channels, bindings, and in-flight delivery jobs', () => {
    const dbPath = path.join(
      os.tmpdir(),
      `mg-gateway-upgrade-${Date.now()}-${Math.random().toString(16).slice(2)}.db`,
    );
    try {
      const oldDb = openSqliteDatabase({
        path: dbPath,
        schema: {},
        migrations: {
          migrations: CHAT_GATEWAY_MIGRATIONS.slice(0, -1),
          migrationsTable: CHAT_GATEWAY_MIGRATIONS_TABLE,
        },
      });

      const nowIso = '2026-12-10T00:00:00.000Z';
      oldDb.client
        .prepare(
          `INSERT INTO provider_accounts (id, provider_type, name, enabled, config_json, secret_enc, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run('bot-legacy', 'telegram', 'Legacy Bot', 1, '{}', 'enc', nowIso, nowIso);
      oldDb.client
        .prepare(
          `INSERT INTO channel_aliases (id, alias, display_name, description, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run('ch-legacy', 'alerts', 'Alerts', null, 1, nowIso, nowIso);
      oldDb.client
        .prepare(
          `INSERT INTO channel_bindings (id, channel_alias_id, provider_account_id, target_type, target_id, target_label, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'bind-legacy',
          'ch-legacy',
          'bot-legacy',
          'chat',
          '10001',
          'Personal',
          1,
          nowIso,
          nowIso,
        );
      oldDb.client
        .prepare(
          `INSERT INTO delivery_jobs (id, dispatch_id, event_id, channel_alias_id, channel_alias, binding_id, provider_account_id, provider_type, target_type, target_id, content, format, urgency, status, attempt_count, max_attempts, next_attempt_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'dj-legacy',
          'disp-legacy',
          'evt-legacy',
          'ch-legacy',
          'alerts',
          'bind-legacy',
          'bot-legacy',
          'telegram',
          'chat',
          '10001',
          'Hello',
          'text',
          'normal',
          'pending',
          0,
          5,
          0,
          nowIso,
          nowIso,
        );
      oldDb.close();

      // Upgrade forward
      const upgraded = openChatGatewayDatabase(dbPath);
      try {
        const ch = upgraded.client
          .prepare('SELECT id, alias, kind, enabled FROM channel_aliases WHERE id = ?')
          .get('ch-legacy') as
          { id: string; alias: string; kind: string; enabled: number } | undefined;
        expect(ch).toEqual({ id: 'ch-legacy', alias: 'alerts', kind: 'auto', enabled: 1 });

        const binding = upgraded.client
          .prepare('SELECT id, chat_kind, target_id FROM channel_bindings WHERE id = ?')
          .get('bind-legacy') as { id: string; chat_kind: string; target_id: string } | undefined;
        expect(binding).toEqual({ id: 'bind-legacy', chat_kind: 'auto', target_id: '10001' });

        const dj = upgraded.client
          .prepare('SELECT id, status FROM delivery_jobs WHERE id = ?')
          .get('dj-legacy') as { id: string; status: string } | undefined;
        expect(dj).toEqual({ id: 'dj-legacy', status: 'pending' });
      } finally {
        upgraded.close();
      }
    } finally {
      rmSync(dbPath, { force: true });
      rmSync(`${dbPath}-wal`, { force: true });
      rmSync(`${dbPath}-shm`, { force: true });
    }
  });
});
