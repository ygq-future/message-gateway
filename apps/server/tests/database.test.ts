import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RuntimeSecrets } from '@mg/shared';
import {
  getStoredGlobalMailProxyUrl,
  openMailCollectorDatabase,
  setGlobalMailProxyUrl,
} from '../src/mail';
import { openChatGatewayDatabase, readGatewaySettings, updateGatewaySettings } from '../src/chat';
import {
  DATABASE_MIGRATIONS_TABLE,
  GUARD_SETTINGS_SETTING_KEY,
  OUTBOUND_PROXY_SETTING_KEY,
  WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
  openWebhookHubDatabase,
  setGuardSettings,
  webhookHubSystemSettings as hubSystemSettings,
} from '../src/hub-app';
import { UNIFIED_DATABASE_FILENAME, openAppDatabase, prepareDatabase } from '../src/database';

const ENCRYPT_KEY = 'k'.repeat(64);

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
  it('shares a single SQLite connection across hub, mail, and chat schema views', () => {
    const dataDir = createDataDir();
    const dbPath = path.join(dataDir, UNIFIED_DATABASE_FILENAME);
    const appDb = openAppDatabase(dbPath);
    try {
      expect(appDb.mailDb.client).toBe(appDb.hubDb.client);
      expect(appDb.chatDb.client).toBe(appDb.hubDb.client);
      setGlobalMailProxyUrl(appDb.mailDb, 'http://127.0.0.1:7891');
      updateGatewaySettings(appDb.chatDb, { httpTimeoutMs: 12000 });
      setGuardSettings(appDb.hubDb, { enabled: true, threshold: 0.6, idleMs: 15000 }, Date.now());
      // Closing borrowed views must not close the underlying connection.
      appDb.mailDb.close();
      appDb.chatDb.close();
      expect(getStoredGlobalMailProxyUrl(appDb.mailDb)).toBe('http://127.0.0.1:7891');
      expect(readGatewaySettings(appDb.chatDb).httpTimeoutMs).toBe(12000);
    } finally {
      appDb.close();
    }
  });

  it('initializes all active tables from the single baseline migration ledger', () => {
    const dataDir = createDataDir();
    const secrets = createSecrets(dataDir);
    const dbPath = prepareDatabase(secrets);
    expect(dbPath).toBe(path.join(dataDir, UNIFIED_DATABASE_FILENAME));

    const mail = openMailCollectorDatabase(dbPath);
    const chat = openChatGatewayDatabase(dbPath);
    const hub = openWebhookHubDatabase(dbPath);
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
    const reopenedHub = openWebhookHubDatabase(dbPath);
    try {
      expect(getStoredGlobalMailProxyUrl(reopenedMail)).toBe('http://127.0.0.1:7891');
      expect(readGatewaySettings(reopenedChat).defaultProxyUrl).toBe('http://127.0.0.1:7891');
      expect(readGatewaySettings(reopenedChat).httpTimeoutMs).toBe(12000);

      const tables = reopenedMail.client
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => row.name);
      expect(tables).toContain('mail_collector_system_settings');
      expect(tables).toContain(WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE);
      expect(tables).toContain('chat_gateway_system_settings');
      expect(tables).toContain(DATABASE_MIGRATIONS_TABLE);
      expect(tables).not.toContain('__drizzle_migrations_mail_collector');
      expect(tables).not.toContain('__drizzle_migrations_webhook_hub');
      expect(tables).not.toContain('__drizzle_migrations_chat_gateway');
      expect(tables).not.toContain('mg_legacy_imports');
      expect(tables).not.toContain('archived_mail_sources');
      expect(tables).not.toContain('mail_jobs');
      expect(
        reopenedMail.client
          .query<{ count: number }, []>(
            `SELECT COUNT(*) AS count FROM "${DATABASE_MIGRATIONS_TABLE}"`,
          )
          .get()?.count,
      ).toBe(2);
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
