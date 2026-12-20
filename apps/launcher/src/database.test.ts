import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RuntimeSecrets } from '@mg/shared';
import {
  MAIL_COLLECTOR_SYSTEM_SETTINGS_TABLE,
  MAIL_PROXY_URL_SETTING_KEY,
  getStoredGlobalMailProxyUrl,
  openMailCollectorDatabase,
  setGlobalMailProxyUrl,
  systemSettings as mailSystemSettings,
} from '@mg/mail-collector';
import {
  CHAT_GATEWAY_MIGRATIONS_TABLE,
  openChatGatewayDatabase,
  readGatewaySettings,
  systemSettings as chatSystemSettings,
  updateGatewaySettings,
} from '@mg/chat-gateway';
import {
  WEBHOOK_HUB_MIGRATIONS_TABLE,
  WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
  openWebhookHubDatabase,
  systemSettings as hubSystemSettings,
} from '../../webhook-hub/src/server/db';
import {
  GUARD_SETTINGS_SETTING_KEY,
  OUTBOUND_PROXY_SETTING_KEY,
  setGuardSettings,
} from '../../webhook-hub/src/server/settings';
import { UNIFIED_DATABASE_FILENAME, prepareDatabase } from './database';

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
});
