import { describe, expect, it } from 'bun:test';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openSqliteDatabase } from '@mg/shared';
import {
  WEBHOOK_HUB_MIGRATIONS,
  WEBHOOK_HUB_MIGRATIONS_TABLE,
  openWebhookHubDatabase,
} from '../../src/db';
import { getAiReadiness } from '../../src/ai/readiness';
import { resolveRuleDeliveryAction } from '../../src/routing/engine';
import { listRoutingRules } from '../../src/routing/store';

describe('Webhook Hub personal-notifications SQLite upgrade & rollback drill', () => {
  it('upgrades a pre-0012 database preserving rules and in-flight jobs while locking untested AI', () => {
    const tmpDir = os.tmpdir();
    const dbPath = path.join(
      tmpDir,
      `mg-hub-upgrade-${Date.now()}-${Math.random().toString(16).slice(2)}.db`,
    );
    try {
      // 1. Initialize database strictly at pre-0012 migration state (migrations 0..11)
      const oldDb = openSqliteDatabase({
        path: dbPath,
        schema: {},
        migrations: {
          migrations: WEBHOOK_HUB_MIGRATIONS.slice(0, 12),
          migrationsTable: WEBHOOK_HUB_MIGRATIONS_TABLE,
        },
      });

      const nowIso = '2026-12-10T00:00:00.000Z';
      const nowMs = Date.parse(nowIso);
      oldDb.client
        .query(
          `INSERT INTO ai_providers (id, name, base_url, model, response_language, api_key_enc, timeout_ms, priority, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'prov-legacy',
          'Legacy AI',
          'https://ai.example.com/v1',
          'gpt-4o',
          'zh-CN',
          'enc',
          30000,
          10,
          1,
          nowIso,
          nowIso,
        );
      oldDb.client
        .query(
          `INSERT INTO routing_rules (id, name, enabled, priority, stop_on_match, conditions_json, mode, content_preset, ai_policy, ai_failure_fallback, target_channel_alias, message_template, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'rule-legacy-ai',
          'Legacy AI Filter',
          1,
          10,
          1,
          JSON.stringify({ sourceTypes: ['email'] }),
          'ai_filter',
          'smart',
          'inherit',
          'forward_original',
          'tg-legacy',
          '{{ai.summary}}',
          nowIso,
          nowIso,
        );
      oldDb.client
        .query(
          `INSERT INTO mail_jobs (id, event_id, idempotency_key, source_key, attempt, status, received_at, created_at, updated_at, next_attempt_at, routes_json, callback_status, callback_attempt_count)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'job-inflight',
          'evt-legacy',
          'idem-legacy',
          'mail-collector',
          1,
          'queued',
          nowIso,
          nowMs,
          nowMs,
          nowMs,
          '[]',
          'pending',
          0,
        );
      oldDb.close();

      // 2. Run forward upgrade (applies 0012 and later additive migrations)
      const upgraded = openWebhookHubDatabase(dbPath);
      try {
        const readiness = getAiReadiness(upgraded);
        expect(readiness.ready).toBe(false);
        expect(readiness.untestedEnabledCount).toBe(1);
        expect(readiness.affectedRules.map((r) => r.id)).toContain('rule-legacy-ai');

        const rules = listRoutingRules(upgraded);
        expect(rules).toHaveLength(1);
        const legacyRule = rules[0]!;
        expect(legacyRule.targetChannelAliases).toEqual(['tg-legacy']);
        expect(legacyRule.pushLocale).toBe('inherit');
        expect(legacyRule.aiFailureFallbackExplicit).toBe(false);
        // Legacy forward_original is the default and now actually forwards; saved pause still pauses.
        expect(resolveRuleDeliveryAction(legacyRule, false)).toBe('fallback_original');
        expect(
          resolveRuleDeliveryAction({ ...legacyRule, aiFailureFallback: 'pause' }, false),
        ).toBe('pause');

        // In-flight mail job preserved
        const jobRow = upgraded.client
          .query('SELECT id, status, callback_status FROM mail_jobs WHERE id = ?')
          .get('job-inflight') as
          { id: string; status: string; callback_status: string } | undefined;
        expect(jobRow).toEqual({
          id: 'job-inflight',
          status: 'queued',
          callback_status: 'pending',
        });

        // 3. Rollback drill check: legacy SELECT projection still succeeds on upgraded schema (additive columns only)
        const rollbackProjection = upgraded.client
          .query(
            'SELECT id, name, mode, ai_policy, ai_failure_fallback, target_channel_alias FROM routing_rules WHERE id = ?',
          )
          .get('rule-legacy-ai') as { id: string; target_channel_alias: string } | undefined;
        expect(rollbackProjection).toMatchObject({
          id: 'rule-legacy-ai',
          target_channel_alias: 'tg-legacy',
        });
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
