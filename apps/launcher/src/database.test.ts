import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decryptSecret, encryptSecret, type RuntimeSecrets } from '@mg/shared';
import {
  MAIL_COLLECTOR_SYSTEM_SETTINGS_TABLE,
  MAIL_PROXY_URL_SETTING_KEY,
  getStoredGlobalMailProxyUrl,
  mailAccounts,
  mailAccountSecretAad,
  openMailCollectorDatabase,
  setGlobalMailProxyUrl,
  systemSettings as mailSystemSettings,
} from '@mg/mail-collector';
import {
  CHAT_GATEWAY_MIGRATIONS_TABLE,
  openChatGatewayDatabase,
  providerAccounts as chatProviderAccounts,
  readGatewaySettings,
  systemSettings as chatSystemSettings,
  updateGatewaySettings,
} from '@mg/chat-gateway';
import {
  WEBHOOK_HUB_AI_PROVIDERS_TABLE,
  WEBHOOK_HUB_MIGRATIONS_TABLE,
  WEBHOOK_HUB_REDACTION_RULES_TABLE,
  WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
  aiProviders,
  openWebhookHubDatabase,
  redactionRules,
  systemSettings as hubSystemSettings,
} from '../../webhook-hub/src/server/db';
import {
  AI_MASTER_SWITCH_SETTING_KEY,
  AI_POLICY_SETTING_KEY,
} from '../../webhook-hub/src/server/ai/providers';
import {
  GUARD_SETTINGS_SETTING_KEY,
  OUTBOUND_PROXY_SETTING_KEY,
  readSetting,
  setGuardSettings,
} from '../../webhook-hub/src/server/settings';
import { LEGACY_IMPORTS_TABLE, UNIFIED_DATABASE_FILENAME, prepareDatabase } from './database';

const FIXTURES_DIR = path.join(import.meta.dir, '__fixtures__', 'legacy');
const MAIL_FIXTURE = path.join(FIXTURES_DIR, 'mail-collector.sql');
const HUB_FIXTURE = path.join(FIXTURES_DIR, 'webhook-hub.sql');
const CHAT_FIXTURE = path.join(FIXTURES_DIR, 'chat-gateway.sql');
const ENCRYPT_KEY = 'k'.repeat(64);
const NOW_ISO = '2026-12-01T00:00:00.000Z';

const tempDirs: string[] = [];

afterAll(() => {
  if (process.platform === 'win32') Bun.gc(true);
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createDataDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mg-unified-db-'));
  tempDirs.push(dir);
  return dir;
}

function createSecrets(dataDir: string): RuntimeSecrets {
  return {
    mode: 'local',
    dataDir,
    secretsFilePath: null,
    sessionSecret: 's'.repeat(32),
    encryptKey: ENCRYPT_KEY,
    needsPasswordSetup: false,
    verifyAdminPassword: () => Promise.resolve(true),
  };
}

function createLegacyDb(filePath: string, fixturePath: string): Database {
  const client = new Database(filePath, { create: true });
  try {
    const sql = readFileSync(fixturePath, 'utf8');
    for (const statement of sql
      .split('--> statement-breakpoint')
      .map((chunk) => chunk.trim())
      .filter((chunk) => chunk.length > 0)) {
      client.run(statement);
    }
    client.run(
      'CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)',
    );
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}

function seedMailLegacyDb(filePath: string): void {
  const client = createLegacyDb(filePath, MAIL_FIXTURE);
  try {
    const insertAccount = client.query(
      `INSERT INTO mail_accounts (
        id, name, provider_preset, email_address, imap_host, imap_port, imap_secure,
        username, secret_enc, auth_type, oauth_config_enc, hub_source_key, folders_json,
        poll_interval_seconds, first_sync_policy, latest_n, body_max_chars, enabled,
        proxy_mode, proxy_url, last_polled_at, last_poll_status, last_error, last_error_code,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const accounts = [
      {
        id: 'acct-1',
        name: 'Primary',
        email: 'primary@example.com',
        password: 'secret-one',
        proxyMode: 'custom',
        proxyUrl: 'http://127.0.0.1:7890',
        hubSourceKey: 'custom-source',
        firstSyncPolicy: 'future_only',
        enabled: 1,
      },
      {
        id: 'acct-2',
        name: 'Secondary',
        email: 'secondary@example.com',
        password: 'secret-two',
        proxyMode: 'inherit',
        proxyUrl: null,
        hubSourceKey: 'mail-collector',
        firstSyncPolicy: 'future_only',
        enabled: 0,
      },
      {
        id: 'acct-3',
        name: 'Third',
        email: 'third@example.com',
        password: 'secret-three',
        proxyMode: 'direct',
        proxyUrl: null,
        hubSourceKey: 'mail-collector',
        firstSyncPolicy: 'latest_n',
        enabled: 1,
      },
    ];
    for (const account of accounts) {
      insertAccount.run(
        account.id,
        account.name,
        'custom',
        account.email,
        'imap.example.com',
        993,
        1,
        account.email,
        encryptSecret(
          JSON.stringify({ password: account.password }),
          ENCRYPT_KEY,
          mailAccountSecretAad(account.id),
        ),
        'password',
        `oauth-${account.id}`,
        account.hubSourceKey,
        '["INBOX"]',
        300,
        account.firstSyncPolicy,
        10,
        8000,
        account.enabled,
        account.proxyMode,
        account.proxyUrl,
        '2026-12-01T01:00:00.000Z',
        'success',
        'old poll error',
        'IMAP_OLD',
        NOW_ISO,
        NOW_ISO,
      );
    }

    const insertSetting = client.query(
      'INSERT INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)',
    );
    insertSetting.run(MAIL_PROXY_URL_SETTING_KEY, JSON.stringify('http://127.0.0.1:7890'), NOW_ISO);
    insertSetting.run('hub.baseUrl', JSON.stringify('http://127.0.0.1:3001'), NOW_ISO);
    insertSetting.run('hub.internalTokenEnc', JSON.stringify('sealed-token'), NOW_ISO);

    client
      .query(
        `INSERT INTO mailbox_cursors (id, account_id, folder, uid_validity, last_uid, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('cursor-1', 'acct-1', 'INBOX', 1, 100, NOW_ISO, NOW_ISO);
    client
      .query(
        `INSERT INTO poll_logs (id, account_id, folder, status, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run('poll-1', 'acct-1', 'INBOX', 'success', NOW_ISO, NOW_ISO);
    client
      .query(
        `INSERT INTO push_outbox (
          id, event_id, idempotency_key, source_key, payload_json, status, next_attempt_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('outbox-1', 'evt-1', 'idem-1', 'mail-collector', '{}', 'pending', 0, NOW_ISO, NOW_ISO);
  } finally {
    client.close();
  }
}

function seedHubLegacyDb(filePath: string): void {
  const client = createLegacyDb(filePath, HUB_FIXTURE);
  try {
    const providerId = 'ai-node-1';
    client
      .query(
        `INSERT INTO ai_providers (
          id, name, base_url, api_key_enc, model, response_language, timeout_ms, priority,
          enabled, created_at, updated_at, analysis_count, success_count, failure_count,
          prompt_tokens, completion_tokens, total_tokens, stats_updated_at, config_version,
          probe_seq, last_test_status, last_test_at, last_test_config_version, last_test_latency_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        providerId,
        'Primary AI',
        'https://ai.example.com/v1',
        encryptSecret('sk-live-key', ENCRYPT_KEY, `webhook-hub:ai-provider:${providerId}`),
        'gpt-4o-mini',
        'zh-CN',
        45000,
        10,
        1,
        NOW_ISO,
        NOW_ISO,
        7,
        6,
        1,
        1200,
        300,
        1500,
        NOW_ISO,
        3,
        2,
        'ok',
        NOW_ISO,
        3,
        42,
      );

    const insertRule = client.query(
      `INSERT INTO redaction_rules (
        id, key, name, description, category, placeholder_type, pattern, flags, validator,
        capture_group, enabled, built_in, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (let i = 0; i < 36; i += 1) {
      insertRule.run(
        `rule-${i}`,
        i === 0 ? 'custom.id-card' : `builtin-${i}`,
        `Rule ${i}`,
        '',
        'personal',
        'ID_CARD',
        `pattern-${i}`,
        'g',
        'none',
        0,
        i % 2 === 0 ? 1 : 0,
        i === 0 ? 0 : 1,
        i,
        NOW_ISO,
        NOW_ISO,
      );
    }

    const insertSetting = client.query(
      'INSERT INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)',
    );
    insertSetting.run(AI_MASTER_SWITCH_SETTING_KEY, JSON.stringify(true), NOW_ISO);
    insertSetting.run(AI_POLICY_SETTING_KEY, JSON.stringify({ summary: 'keep short' }), NOW_ISO);
    insertSetting.run(
      GUARD_SETTINGS_SETTING_KEY,
      JSON.stringify({ enabled: true, threshold: 0.7, idleMs: 30000 }),
      NOW_ISO,
    );
    insertSetting.run(OUTBOUND_PROXY_SETTING_KEY, JSON.stringify('http://127.0.0.1:7890'), NOW_ISO);
    insertSetting.run('gateway.baseUrl', JSON.stringify('http://127.0.0.1:3200'), NOW_ISO);
    insertSetting.run('audit.retentionDays', JSON.stringify(30), NOW_ISO);
    insertSetting.run('network.ingress', JSON.stringify({ host: '0.0.0.0' }), NOW_ISO);
    insertSetting.run('internalMail.retainRawPayload', JSON.stringify(true), NOW_ISO);

    client
      .query(
        `INSERT INTO sources (
          id, key, name, source_type, auth_type, adapter_type, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('src-1', 'webhook', 'Webhook', 'webhook', 'none', 'webhook', NOW_ISO, NOW_ISO);
    client
      .query(
        `INSERT INTO routing_rules (
          id, name, target_channel_alias, message_template, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run('route-1', 'Route', 'alerts', '{{content}}', NOW_ISO, NOW_ISO);
    client
      .query(
        `INSERT INTO event_audits (
          id, event_id, source_key, origin, status, ai_status, occurred_at, received_at,
          stage_ingress_json, stage_normalized_json, stage_redaction_json, stage_ai_json,
          stage_routing_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'audit-1',
        'evt-1',
        'webhook',
        'webhook',
        'processed',
        'skipped',
        NOW_ISO,
        NOW_ISO,
        '{}',
        '{}',
        '{}',
        '{}',
        '{}',
        Date.parse(NOW_ISO),
      );
    client
      .query(
        `INSERT INTO redaction_mappings (
          id, event_id, source_key, field, placeholder, placeholder_type, value_enc, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'mapping-1',
        'evt-1',
        'webhook',
        'content',
        '{{EMAIL_1}}',
        'EMAIL',
        'sealed-value',
        Date.parse(NOW_ISO),
        Date.parse(NOW_ISO) + 1000,
      );
    client
      .query(
        `INSERT INTO ai_failures (
          id, provider_name, model, kind, status, latency_ms, prompt_enc, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'failure-1',
        'Primary AI',
        'gpt-4o-mini',
        'analysis',
        'timeout',
        100,
        'sealed-prompt',
        Date.parse(NOW_ISO),
        Date.parse(NOW_ISO) + 1000,
      );
    client
      .query(
        `INSERT INTO mail_jobs (
          id, event_id, idempotency_key, source_key, received_at, created_at, updated_at, next_attempt_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'job-1',
        'evt-1',
        'idem-1',
        'mail-collector',
        NOW_ISO,
        Date.parse(NOW_ISO),
        Date.parse(NOW_ISO),
        Date.parse(NOW_ISO),
      );
    client
      .query(
        'INSERT INTO dedup_keys (source_key, dedup_key, expires_at, created_at) VALUES (?, ?, ?, ?)',
      )
      .run('webhook', 'dedup-1', Date.parse(NOW_ISO), Date.parse(NOW_ISO));
    client
      .query(
        'INSERT INTO mail_body_claims (key, event_id, account_id, expires_at) VALUES (?, ?, ?, ?)',
      )
      .run('claim-1', 'evt-1', 'acct-1', Date.parse(NOW_ISO));
    client
      .query('INSERT INTO source_notification_states (source_ref, updated_at) VALUES (?, ?)')
      .run('mail-collector', NOW_ISO);
    client
      .query(
        `INSERT INTO archived_mail_sources (
          id, key, name, source_type, auth_type, adapter_type, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'archived-1',
        'mail',
        'Archived Mail',
        'email',
        'none',
        'mail_collector',
        NOW_ISO,
        NOW_ISO,
      );
  } finally {
    client.close();
  }
}

function seedChatLegacyDb(filePath: string): void {
  const client = createLegacyDb(filePath, CHAT_FIXTURE);
  try {
    client
      .query(
        `INSERT INTO provider_accounts (
          id, provider_type, name, enabled, config_json, secret_enc, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('bot-1', 'telegram', 'Legacy Bot', 1, '{}', 'sealed-bot', NOW_ISO, NOW_ISO);
    client
      .query('INSERT INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run('default_proxy_url', JSON.stringify('http://127.0.0.1:7890'), NOW_ISO);
  } finally {
    client.close();
  }
}

function hashFile(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function tableCount(client: Database, table: string): number {
  const row = client.query<{ count: number }, []>(`SELECT COUNT(*) AS count FROM "${table}"`).get();
  return Number(row?.count ?? 0);
}

describe('unified database preparation', () => {
  it('moves an existing IMAP proxy into shared settings once and respects clearing it', () => {
    const secrets = createSecrets(createDataDir());
    const dbPath = prepareDatabase(secrets);
    const mail = openMailCollectorDatabase(dbPath);
    try {
      mail.client.run(
        'INSERT INTO mail_collector_system_settings (key,value_json,updated_at) VALUES (?,?,?)',
        [MAIL_PROXY_URL_SETTING_KEY, JSON.stringify('http://localhost:7888'), NOW_ISO],
      );
      prepareDatabase(secrets);
      expect(getStoredGlobalMailProxyUrl(mail)).toBe('http://localhost:7888');
      expect(mail.db.select().from(mailSystemSettings).all()).toHaveLength(0);
      setGlobalMailProxyUrl(mail, null);
      prepareDatabase(secrets);
      expect(getStoredGlobalMailProxyUrl(mail)).toBeNull();
    } finally {
      mail.close();
    }
  });
  it('runs all three module migrations in one file with isolated tables and ledgers', () => {
    const dataDir = createDataDir();
    const secrets = createSecrets(dataDir);
    const dbPath = prepareDatabase(secrets);
    expect(dbPath).toBe(path.join(dataDir, UNIFIED_DATABASE_FILENAME));

    const mail = openMailCollectorDatabase(dbPath);
    const chat = openChatGatewayDatabase(dbPath);
    const hub = openWebhookHubDatabase(dbPath, { encryptKey: ENCRYPT_KEY });
    try {
      setGlobalMailProxyUrl(mail, 'http://127.0.0.1:7891');
      updateGatewaySettings(chat, { httpTimeoutMs: 12000 });
      setGuardSettings(hub, { enabled: true, threshold: 0.6, idleMs: 15000 }, Date.now());
    } finally {
      mail.close();
      chat.close();
      hub.close();
    }

    const reopenedMail = openMailCollectorDatabase(dbPath);
    const reopenedChat = openChatGatewayDatabase(dbPath);
    const reopenedHub = openWebhookHubDatabase(dbPath, { encryptKey: ENCRYPT_KEY });
    try {
      expect(getStoredGlobalMailProxyUrl(reopenedMail)).toBe('http://127.0.0.1:7891');
      expect(readGatewaySettings(reopenedChat).defaultProxyUrl).toBe('http://127.0.0.1:7891');
      expect(readGatewaySettings(reopenedChat).httpTimeoutMs).toBe(12000);

      const tables = reopenedMail.client
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => row.name);
      expect(tables).toContain(MAIL_COLLECTOR_SYSTEM_SETTINGS_TABLE);
      expect(tables).toContain(WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE);
      expect(tables).toContain('chat_gateway_system_settings');
      expect(tables).not.toContain('system_settings');
      expect(tables).toContain('__drizzle_migrations_mail_collector');
      expect(tables).toContain(WEBHOOK_HUB_MIGRATIONS_TABLE);
      expect(tables).toContain(CHAT_GATEWAY_MIGRATIONS_TABLE);

      expect(reopenedMail.db.select().from(mailSystemSettings).all()).toHaveLength(0);
      expect(
        reopenedChat.db
          .select()
          .from(chatSystemSettings)
          .all()
          .map((row) => row.key),
      ).not.toContain('default_proxy_url');
      expect(
        reopenedHub.db
          .select()
          .from(hubSystemSettings)
          .all()
          .map((row) => row.key)
          .sort(),
      ).toEqual([GUARD_SETTINGS_SETTING_KEY, OUTBOUND_PROXY_SETTING_KEY].sort());
    } finally {
      reopenedMail.close();
      reopenedChat.close();
      reopenedHub.close();
    }
  });

  it('imports only the whitelisted legacy configuration atomically and idempotently', () => {
    const dataDir = createDataDir();
    const secrets = createSecrets(dataDir);
    const mailPath = path.join(dataDir, 'mail-collector.db');
    const hubPath = path.join(dataDir, 'webhook-hub.db');
    const chatPath = path.join(dataDir, 'chat-gateway.db');
    seedMailLegacyDb(mailPath);
    seedHubLegacyDb(hubPath);
    seedChatLegacyDb(chatPath);

    const beforeHashes = new Map([
      [mailPath, hashFile(mailPath)],
      [hubPath, hashFile(hubPath)],
      [chatPath, hashFile(chatPath)],
    ]);

    const dbPath = prepareDatabase(secrets);

    for (const [filePath, before] of beforeHashes) {
      expect(existsSync(filePath)).toBe(true);
      expect(hashFile(filePath)).toBe(before);
    }

    const mail = openMailCollectorDatabase(dbPath);
    try {
      const accounts = mail.db
        .select()
        .from(mailAccounts)
        .all()
        .sort((a, b) => a.id.localeCompare(b.id));
      expect(accounts).toHaveLength(3);
      expect(accounts.map((account) => account.id)).toEqual(['acct-1', 'acct-2', 'acct-3']);

      const primary = accounts[0]!;
      expect(primary.name).toBe('Primary');
      expect(primary.proxyMode).toBe('custom');
      expect(primary.proxyUrl).toBe('http://127.0.0.1:7890');
      expect(primary.hubSourceKey).toBe('custom-source');
      expect(primary.oauthConfigEnc).toBe('oauth-acct-1');
      expect(primary.lastPolledAt).toBeNull();
      expect(primary.lastPollStatus).toBeNull();
      expect(primary.lastError).toBeNull();
      expect(primary.lastErrorCode).toBeNull();
      expect(decryptSecret(primary.secretEnc, ENCRYPT_KEY, mailAccountSecretAad('acct-1'))).toBe(
        JSON.stringify({ password: 'secret-one' }),
      );

      const secondary = accounts[1]!;
      expect(secondary.enabled).toBe(false);
      expect(secondary.proxyMode).toBe('inherit');
      expect(secondary.proxyUrl).toBeNull();

      const mailSettings = mail.db.select().from(mailSystemSettings).all();
      expect(mailSettings).toHaveLength(0);
      expect(getStoredGlobalMailProxyUrl(mail)).toBe('http://127.0.0.1:7890');

      expect(tableCount(mail.client, 'mailbox_cursors')).toBe(0);
      expect(tableCount(mail.client, 'poll_logs')).toBe(0);
      expect(tableCount(mail.client, 'push_outbox')).toBe(0);
    } finally {
      mail.close();
    }

    const hub = openWebhookHubDatabase(dbPath, { encryptKey: ENCRYPT_KEY });
    try {
      const providers = hub.db.select().from(aiProviders).all();
      expect(providers).toHaveLength(1);
      expect(providers[0]).toMatchObject({
        id: 'ai-node-1',
        name: 'Primary AI',
        model: 'gpt-4o-mini',
        timeoutMs: 45000,
        priority: 10,
        enabled: true,
        analysisCount: 7,
        successCount: 6,
        failureCount: 1,
        totalTokens: 1500,
        configVersion: 3,
        probeSeq: 2,
        lastTestStatus: 'ok',
        lastTestLatencyMs: 42,
      });
      expect(
        decryptSecret(providers[0]!.apiKeyEnc, ENCRYPT_KEY, 'webhook-hub:ai-provider:ai-node-1'),
      ).toBe('sk-live-key');

      const rules = hub.db.select().from(redactionRules).all();
      expect(rules).toHaveLength(36);
      expect(rules.find((rule) => rule.id === 'rule-0')).toMatchObject({
        key: 'custom.id-card',
        builtIn: false,
        enabled: true,
      });

      const settingKeys = hub.db
        .select()
        .from(hubSystemSettings)
        .all()
        .map((row) => row.key)
        .sort();
      expect(settingKeys).toEqual(
        [
          AI_MASTER_SWITCH_SETTING_KEY,
          AI_POLICY_SETTING_KEY,
          GUARD_SETTINGS_SETTING_KEY,
          OUTBOUND_PROXY_SETTING_KEY,
        ].sort(),
      );
      expect(readSetting(hub, AI_POLICY_SETTING_KEY)).toEqual({ summary: 'keep short' });

      for (const table of [
        'sources',
        'routing_rules',
        'event_audits',
        'redaction_mappings',
        'ai_failures',
        'mail_jobs',
        'dedup_keys',
        'mail_body_claims',
        'source_notification_states',
        'archived_mail_sources',
      ]) {
        expect(tableCount(hub.client, table)).toBe(0);
      }
      expect(tableCount(hub.client, WEBHOOK_HUB_AI_PROVIDERS_TABLE)).toBe(1);
      expect(tableCount(hub.client, WEBHOOK_HUB_REDACTION_RULES_TABLE)).toBe(36);

      const markers = hub.client
        .query<{ source: string }, []>(
          `SELECT source FROM "${LEGACY_IMPORTS_TABLE}" ORDER BY source`,
        )
        .all();
      expect(markers.map((row) => row.source)).toEqual(['mail-collector.db', 'webhook-hub.db']);
    } finally {
      hub.close();
    }

    const chat = openChatGatewayDatabase(dbPath);
    try {
      expect(chat.db.select().from(chatProviderAccounts).all()).toHaveLength(0);
      expect(chat.db.select().from(chatSystemSettings).all()).toHaveLength(0);
    } finally {
      chat.close();
    }

    // A second preparation is a no-op even if imported rows were later removed.
    const mutateMail = openMailCollectorDatabase(dbPath);
    try {
      mutateMail.client.query('DELETE FROM mail_accounts WHERE id = ?').run('acct-2');
    } finally {
      mutateMail.close();
    }
    expect(prepareDatabase(secrets)).toBe(dbPath);
    const mailAfter = openMailCollectorDatabase(dbPath);
    try {
      expect(mailAfter.db.select().from(mailAccounts).all()).toHaveLength(2);
    } finally {
      mailAfter.close();
    }
  });

  it('keeps existing accounts and leaves the import pending on a uniqueness conflict', () => {
    const dataDir = createDataDir();
    const secrets = createSecrets(dataDir);
    const dbPath = prepareDatabase(secrets);
    const mail = openMailCollectorDatabase(dbPath);
    try {
      seedMailLegacyDb(path.join(dataDir, 'mail-collector.db'));
      mail.client.run(`ATTACH DATABASE ? AS legacy`, [path.join(dataDir, 'mail-collector.db')]);
      mail.client.run('INSERT INTO mail_accounts SELECT * FROM legacy.mail_accounts LIMIT 1');
      mail.client.run('DETACH DATABASE legacy');
      expect(() => prepareDatabase(secrets)).toThrow(/UNIQUE constraint/);
      expect(tableCount(mail.client, 'mail_accounts')).toBe(1);
      expect(tableCount(mail.client, LEGACY_IMPORTS_TABLE)).toBe(0);
    } finally {
      mail.close();
    }
  });

  it('rolls back the whole first import when one legacy file is unreadable, then retries cleanly', () => {
    const dataDir = createDataDir();
    const secrets = createSecrets(dataDir);
    const mailPath = path.join(dataDir, 'mail-collector.db');
    const hubPath = path.join(dataDir, 'webhook-hub.db');
    seedMailLegacyDb(mailPath);
    writeFileSync(hubPath, 'not a sqlite database');

    expect(() => prepareDatabase(secrets)).toThrow();

    const dbPath = path.join(dataDir, UNIFIED_DATABASE_FILENAME);
    const mail = openMailCollectorDatabase(dbPath);
    try {
      expect(mail.db.select().from(mailAccounts).all()).toHaveLength(0);
      expect(tableCount(mail.client, LEGACY_IMPORTS_TABLE)).toBe(0);
    } finally {
      mail.close();
    }
    const hub = openWebhookHubDatabase(dbPath, { encryptKey: ENCRYPT_KEY });
    try {
      expect(hub.db.select().from(redactionRules).all()).toHaveLength(0);
      expect(hub.db.select().from(aiProviders).all()).toHaveLength(0);
    } finally {
      hub.close();
    }

    rmSync(hubPath, { force: true });
    seedHubLegacyDb(hubPath);
    expect(prepareDatabase(secrets)).toBe(dbPath);

    const mailRetry = openMailCollectorDatabase(dbPath);
    try {
      expect(mailRetry.db.select().from(mailAccounts).all()).toHaveLength(3);
    } finally {
      mailRetry.close();
    }
    const hubRetry = openWebhookHubDatabase(dbPath, { encryptKey: ENCRYPT_KEY });
    try {
      expect(hubRetry.db.select().from(aiProviders).all()).toHaveLength(1);
      expect(hubRetry.db.select().from(redactionRules).all()).toHaveLength(36);
    } finally {
      hubRetry.close();
    }
  });
});
