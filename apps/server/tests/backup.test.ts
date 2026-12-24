import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  decryptSecret,
  decryptStoredProxyUrl,
  encryptSecret,
  encryptStoredProxyUrl,
} from '@mg/shared';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  SOURCE_REPLY_DEFAULTS,
  type BackupImportResponse,
  type BackupPreviewResponse,
  type BackupSectionId,
} from '@mg/shared/contracts';
import { createWebhookHubAdminApp, createWebhookHubRuntime } from '../src/hub-app';
import { createSource, decryptSourceSecret, findSourceByKey } from '../src/sources/repository';
import { createAiProvider, listAiProviders } from '../src/ai/providers';
import {
  getDefaultProxyUrl,
  getGuardSettings,
  getSystemOneConfig,
  setDefaultProxyUrl,
  setGuardSettings,
  setMessageRetentionDays,
  setSystemOneConfig,
} from '../src/settings';
import { probeHttpProxy } from '../src/backup/proxy-probe';
import { exportBackup, getBackupSummary, importBackup, previewBackup } from '../src/backup/service';
import { openWebhookHubDatabase } from '../src/db';
import { registerAdminBackupRoutes } from '../src/routes/admin-backup';
import { mailAccountProxyAad } from '../src/mail/accounts';
import { mailAccountSecretAad } from '../src/mail/imap/probe';
import { providerAccountProxyAad, providerAccountSecretAad } from '../src/chat/providers/types';
import { auditRawPayloadAad } from '../src/audit/store';
import { INGRESS_NETWORK_SETTING_KEY, type NetworkInterfaceAddress } from '../src/network';
import {
  AUTH_ATTEMPTS_SETTING_KEY,
  AUTH_MFA_SETTING_KEY,
  AUTH_SESSION_EPOCH_SETTING_KEY,
} from '../src/auth-security';
import { writeSetting } from '../src/settings';
import { openChatGatewayDatabase, updateGatewaySettings } from '../src/chat/db';

const SOURCE_KEY = 's'.repeat(64);
const TARGET_KEY = 't'.repeat(64);
const SESSION_SECRET = 'x'.repeat(64);
const TEST_PASSPHRASE = 'BackupTest!2026';
const PASSWORD_HASH = 'scrypt$N=16384,r=8,p=1$aaaaaaaaaaaaaaaaaaaaaa$bbbbbbbbbbbbbbbbbbbbbb';

function createTestEnv(
  encryptKey: string,
  interfaces: NetworkInterfaceAddress[] = [{ name: 'eth0', address: '192.168.1.10' }],
) {
  const dir = mkdtempSync(path.join(tmpdir(), 'mg-backup-test-'));
  const dbPath = path.join(dir, 'message-gateway.db');
  const secrets = {
    mode: 'production' as const,
    dataDir: dir,
    secretsFilePath: null,
    sessionSecret: SESSION_SECRET,
    encryptKey,
    needsPasswordSetup: false,
    verifyAdminPassword: (candidate: string) => Promise.resolve(candidate === 'test-password-1234'),
  };
  const runtime = createWebhookHubRuntime({
    dbPath,
    secrets,
    now: () => Date.parse('2026-12-22T08:00:00.000Z'),
    networkInterfaces: () => interfaces,
    defaultPublicBind: { host: '127.0.0.1', port: 3000 },
  });
  return {
    dir,
    dbPath,
    secrets,
    runtime,
    cleanup: () => {
      runtime.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

describe('backup & restore', () => {
  test('round-trips all data and re-encrypts secrets across different encrypt keys', async () => {
    const src = createTestEnv(SOURCE_KEY, [{ name: 'eth0', address: '192.168.1.10' }]);
    const dst = createTestEnv(TARGET_KEY, [{ name: 'eth0', address: '192.168.1.10' }]);
    try {
      const nowIso = '2026-12-22T08:00:00.000Z';
      const client = src.runtime.db.client;

      createSource(
        src.runtime.db,
        {
          key: 'github-ops',
          name: 'GitHub Ops',
          enabled: true,
          mode: 'pipeline',
          auth: {
            type: 'hmac',
            algorithm: 'sha256',
            encoding: 'hex',
            payloadMode: 'raw-body',
            signatureHeader: 'x-hub-signature-256',
            requireTimestamp: false,
            timestampHeader: 'x-hub-timestamp',
            timestampToleranceSeconds: 300,
            timestampUnit: 'auto',
            timestampOrder: 'body-first',
            timestampSeparator: '.',
          },
          authSecret: 'whsec-source-secret-999',
          trustedInternal: false,
          adapter: { type: 'generic_json', mapping: { contentPath: '$.text' } },
          rateLimit: { limit: 60, windowSeconds: 60 },
          dedupWindowSeconds: 300,
          reply: { ...SOURCE_REPLY_DEFAULTS },
        },
        SOURCE_KEY,
      );

      createAiProvider(
        src.runtime.db,
        {
          name: 'OpenAI Primary',
          baseUrl: 'https://api.example.com/v1',
          model: 'gpt-4o-mini',
          apiKey: 'sk-ai-secret-123',
          priority: 10,
          enabled: true,
          proxyMode: 'custom',
          proxyUrl: 'http://user:pass@127.0.0.1:7890',
        },
        SOURCE_KEY,
      );

      setDefaultProxyUrl(src.runtime.db, 'http://global:pw@127.0.0.1:8080', Date.now(), SOURCE_KEY);
      setMessageRetentionDays(src.runtime.db, 30);
      setSystemOneConfig(
        src.runtime.db,
        {
          baseUrl: 'http://127.0.0.1:11434/v1',
          model: 'qwen',
          apiKey: 's1-secret-456',
          proxyMode: 'custom',
          proxyUrl: 'http://s1:pw@127.0.0.1:7891',
        },
        SOURCE_KEY,
      );
      const chatDb = openChatGatewayDatabase(src.dbPath);
      try {
        updateGatewaySettings(chatDb, {
          qqDailyQuotaLimit: 500,
          qqDailyQuotaWarningThreshold: 400,
          httpTimeoutMs: 20_000,
        });
      } finally {
        chatDb.close();
      }

      client
        .query(
          `INSERT INTO mail_accounts (
            id, name, provider_preset, email_address, imap_host, imap_port, imap_secure,
            username, secret_enc, auth_type, hub_source_key, folders_json, poll_interval_seconds,
            first_sync_policy, latest_n, body_max_chars, enabled, proxy_mode, proxy_url, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'mail-1',
          'Main Mail',
          'custom',
          'ops@example.com',
          'imap.example.com',
          993,
          1,
          'ops@example.com',
          encryptSecret(
            JSON.stringify({ password: 'imap-password-xyz' }),
            SOURCE_KEY,
            mailAccountSecretAad('mail-1'),
          ),
          'password',
          'mail-collector',
          '["INBOX"]',
          300,
          'future_only',
          10,
          8000,
          1,
          'custom',
          encryptStoredProxyUrl(
            'http://mail:pw@127.0.0.1:7892',
            SOURCE_KEY,
            mailAccountProxyAad('mail-1'),
          ),
          nowIso,
          nowIso,
        );

      client
        .query(
          `INSERT INTO provider_accounts (
            id, provider_type, name, enabled, config_json, secret_enc, proxy_mode, proxy_url, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'bot-1',
          'telegram',
          'TG Bot',
          1,
          '{}',
          encryptSecret(
            JSON.stringify({ botToken: '123:tg-secret' }),
            SOURCE_KEY,
            providerAccountSecretAad('bot-1'),
          ),
          'custom',
          encryptStoredProxyUrl(
            'http://bot:pw@127.0.0.1:7893',
            SOURCE_KEY,
            providerAccountProxyAad('bot-1'),
          ),
          nowIso,
          nowIso,
        );

      client
        .query(
          `INSERT INTO event_audits (
            id, event_id, source_key, source_type, origin, status, ai_status, occurred_at, received_at,
            stage_ingress_json, stage_normalized_json, stage_redaction_json, stage_ai_json, stage_routing_json,
            raw_payload_enc, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'audit-1',
          'evt-1',
          'github-ops',
          'webhook',
          'external',
          'dispatched',
          'ok',
          nowIso,
          nowIso,
          '{}',
          '{}',
          '{}',
          '{}',
          '{}',
          encryptSecret('{"otp":"654321"}', SOURCE_KEY, auditRawPayloadAad('audit-1')),
          1000,
        );

      client
        .query(
          `INSERT INTO ai_failures (
            id, provider_id, provider_name, model, kind, status, event_id, source_key,
            http_status, latency_ms, error, prompt_enc, response_enc, created_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'fail-1',
          null,
          'OpenAI Primary',
          'gpt-4o-mini',
          'analysis',
          'http_error',
          'evt-1',
          'github-ops',
          500,
          120,
          'upstream 500',
          encryptSecret('{"system":"s","user":"u"}', SOURCE_KEY, 'webhook-hub:ai-failure:fail-1'),
          encryptSecret('raw-err-body', SOURCE_KEY, 'webhook-hub:ai-failure:fail-1'),
          1000,
          9999999999999,
        );

      writeSetting(
        src.runtime.db,
        AUTH_MFA_SETTING_KEY,
        {
          enabled: true,
          enabledAt: nowIso,
          secretEnc: encryptSecret(
            'JBSWY3DPEHPK3PXP',
            SOURCE_KEY,
            'webhook-hub:admin-mfa:secret:v1',
          ),
          lastUsedStep: 12,
          recoveryCodeHashes: [PASSWORD_HASH],
          pendingSecretEnc: encryptSecret(
            'PENDINGSECRET',
            SOURCE_KEY,
            'webhook-hub:admin-mfa:pending:v1',
          ),
          pendingExpiresAtMs: 999999,
        },
        Date.now(),
      );
      writeSetting(src.runtime.db, AUTH_SESSION_EPOCH_SETTING_KEY, 9, Date.now());
      writeSetting(
        src.runtime.db,
        AUTH_ATTEMPTS_SETTING_KEY,
        { buckets: {}, globalFailures: [1, 2] },
        Date.now(),
      );
      writeSetting(
        src.runtime.db,
        INGRESS_NETWORK_SETTING_KEY,
        {
          mode: 'lan',
          port: 3000,
          interfaceName: 'eth0',
          address: '192.168.1.10',
          customBindHost: null,
          externalBaseUrl: null,
        },
        Date.now(),
      );

      const allSections = getBackupSummary(src.runtime).sections.map((s) => s.id);
      const envelope = await exportBackup(src.runtime, {
        sections: allSections,
        passphrase: TEST_PASSPHRASE,
      });
      expect(envelope.format).toBe(BACKUP_FORMAT);
      expect(envelope.version).toBe(BACKUP_VERSION);
      expect(envelope.encrypted).toBe(true);

      const rawJson = JSON.stringify(envelope);
      expect(rawJson).not.toContain('PENDINGSECRET');
      expect(rawJson).not.toContain('whsec-source-secret-999');
      expect(rawJson).not.toContain(AUTH_SESSION_EPOCH_SETTING_KEY);
      expect(rawJson).not.toContain(AUTH_ATTEMPTS_SETTING_KEY);

      const result = await importBackup(dst.runtime, rawJson, {
        sections: allSections,
        mode: 'replace',
        passphrase: TEST_PASSPHRASE,
      });
      expect(result.ok).toBe(true);

      const importedSource = findSourceByKey(dst.runtime.db, 'github-ops');
      expect(importedSource).toBeDefined();
      expect(decryptSourceSecret(importedSource!, TARGET_KEY)).toBe('whsec-source-secret-999');

      const [aiProvider] = listAiProviders(dst.runtime.db, TARGET_KEY);
      expect(aiProvider?.name).toBe('OpenAI Primary');

      expect(getDefaultProxyUrl(dst.runtime.db, TARGET_KEY)).toBe(
        'http://global:pw@127.0.0.1:8080',
      );
      const s1 = getSystemOneConfig(dst.runtime.db, TARGET_KEY);
      expect(s1.apiKey).toBe('s1-secret-456');

      const mailRow = dst.runtime.db.client
        .query('SELECT secret_enc, proxy_url FROM mail_accounts WHERE id = ?')
        .get('mail-1') as { secret_enc: string; proxy_url: string };
      expect(decryptSecret(mailRow.secret_enc, TARGET_KEY, mailAccountSecretAad('mail-1'))).toBe(
        JSON.stringify({ password: 'imap-password-xyz' }),
      );
      expect(
        decryptStoredProxyUrl(mailRow.proxy_url, TARGET_KEY, mailAccountProxyAad('mail-1')),
      ).toBe('http://mail:pw@127.0.0.1:7892');

      const botRow = dst.runtime.db.client
        .query('SELECT secret_enc, proxy_url FROM provider_accounts WHERE id = ?')
        .get('bot-1') as { secret_enc: string; proxy_url: string };
      expect(decryptSecret(botRow.secret_enc, TARGET_KEY, providerAccountSecretAad('bot-1'))).toBe(
        JSON.stringify({ botToken: '123:tg-secret' }),
      );
      expect(
        decryptStoredProxyUrl(botRow.proxy_url, TARGET_KEY, providerAccountProxyAad('bot-1')),
      ).toBe('http://bot:pw@127.0.0.1:7893');

      const auditRow = dst.runtime.db.client
        .query('SELECT raw_payload_enc FROM event_audits WHERE id = ?')
        .get('audit-1') as { raw_payload_enc: string };
      expect(
        decryptSecret(auditRow.raw_payload_enc, TARGET_KEY, auditRawPayloadAad('audit-1')),
      ).toBe('{"otp":"654321"}');

      const failRow = dst.runtime.db.client
        .query('SELECT prompt_enc, response_enc FROM ai_failures WHERE id = ?')
        .get('fail-1') as { prompt_enc: string; response_enc: string };
      expect(decryptSecret(failRow.prompt_enc, TARGET_KEY, 'webhook-hub:ai-failure:fail-1')).toBe(
        '{"system":"s","user":"u"}',
      );
      expect(decryptSecret(failRow.response_enc, TARGET_KEY, 'webhook-hub:ai-failure:fail-1')).toBe(
        'raw-err-body',
      );

      const mfaRow = dst.runtime.db.client
        .query('SELECT value_json FROM webhook_hub_system_settings WHERE key = ?')
        .get(AUTH_MFA_SETTING_KEY) as { value_json: string };
      const mfaParsed = JSON.parse(mfaRow.value_json) as {
        secretEnc: string;
        pendingSecretEnc: null;
      };
      expect(
        decryptSecret(mfaParsed.secretEnc, TARGET_KEY, 'webhook-hub:admin-mfa:secret:v1'),
      ).toBe('JBSWY3DPEHPK3PXP');
      expect(mfaParsed.pendingSecretEnc).toBeNull();
    } finally {
      src.cleanup();
      dst.cleanup();
    }
  });

  test('skips incompatible network_ingress NIC policy on preview and import', async () => {
    const src = createTestEnv(SOURCE_KEY, [{ name: 'eth0', address: '192.168.1.10' }]);
    const dstMissing = createTestEnv(TARGET_KEY, [{ name: 'en0', address: '10.0.0.5' }]);
    const dstChanged = createTestEnv(TARGET_KEY, [{ name: 'eth0', address: '192.168.2.20' }]);
    try {
      writeSetting(
        src.runtime.db,
        INGRESS_NETWORK_SETTING_KEY,
        {
          mode: 'lan',
          port: 3000,
          interfaceName: 'eth0',
          address: '192.168.1.10',
          customBindHost: null,
          externalBaseUrl: null,
        },
        Date.now(),
      );

      const rawJson = JSON.stringify(
        await exportBackup(src.runtime, {
          sections: ['network_ingress'],
          passphrase: TEST_PASSPHRASE,
        }),
      );

      const previewMissing = await previewBackup(dstMissing.runtime, rawJson, TEST_PASSPHRASE);
      expect(previewMissing.sections[0]?.compatible).toBe(false);
      expect(previewMissing.sections[0]?.skipReason).toBe('interface_missing');

      const importMissing = await importBackup(dstMissing.runtime, rawJson, {
        sections: ['network_ingress'],
        mode: 'merge',
        passphrase: TEST_PASSPHRASE,
      });
      expect(importMissing.outcomes[0]).toMatchObject({
        id: 'network_ingress',
        status: 'skipped',
        skipReason: 'interface_missing',
        importedCount: 0,
      });

      const previewChanged = await previewBackup(dstChanged.runtime, rawJson, TEST_PASSPHRASE);
      expect(previewChanged.sections[0]?.compatible).toBe(false);
      expect(previewChanged.sections[0]?.skipReason).toBe('address_changed');

      writeSetting(
        src.runtime.db,
        INGRESS_NETWORK_SETTING_KEY,
        {
          mode: 'custom',
          port: 3000,
          interfaceName: null,
          address: null,
          customBindHost: '192.168.99.99',
          externalBaseUrl: null,
        },
        Date.now(),
      );
      const customJson = JSON.stringify(
        await exportBackup(src.runtime, {
          sections: ['network_ingress'],
          passphrase: TEST_PASSPHRASE,
        }),
      );
      const customPreview = await previewBackup(dstMissing.runtime, customJson, TEST_PASSPHRASE);
      expect(customPreview.sections[0]?.compatible).toBe(false);
      expect(customPreview.sections[0]?.skipReason).toBe('custom_bind_unavailable');
    } finally {
      src.cleanup();
      dstMissing.cleanup();
      dstChanged.cleanup();
    }
  });

  test('encrypts and decrypts passphrase-protected archives', async () => {
    const src = createTestEnv(SOURCE_KEY);
    const dst = createTestEnv(TARGET_KEY);
    try {
      createSource(
        src.runtime.db,
        {
          key: 'vault-src',
          name: 'Vault Source',
          enabled: true,
          mode: 'pipeline',
          auth: { type: 'bearer' },
          authSecret: 'super-secret-bearer',
          trustedInternal: false,
          adapter: { type: 'generic_json', mapping: { contentPath: '$.text' } },
          rateLimit: { limit: 60, windowSeconds: 60 },
          dedupWindowSeconds: 300,
          reply: { ...SOURCE_REPLY_DEFAULTS },
        },
        SOURCE_KEY,
      );

      const envelope = await exportBackup(src.runtime, {
        sections: ['sources'],
        passphrase: 'Correct-Horse!1',
      });
      expect(envelope.encrypted).toBe(true);
      const rawJson = JSON.stringify(envelope);
      expect(rawJson).not.toContain('super-secret-bearer');

      let missingErr: unknown;
      try {
        await previewBackup(dst.runtime, rawJson);
      } catch (err) {
        missingErr = err;
      }
      expect(missingErr).toMatchObject({ code: 'passphrase_required', httpStatus: 400 });

      let wrongErr: unknown;
      try {
        await previewBackup(dst.runtime, rawJson, 'Wrong-Password!1');
      } catch (err) {
        wrongErr = err;
      }
      expect(wrongErr).toMatchObject({ code: 'invalid_passphrase', httpStatus: 422 });

      const preview = await previewBackup(dst.runtime, rawJson, 'Correct-Horse!1');
      expect(preview.encrypted).toBe(true);
      expect(preview.sections.map((s) => s.id)).toEqual(['sources']);

      await importBackup(dst.runtime, rawJson, {
        sections: ['sources'],
        mode: 'merge',
        passphrase: 'Correct-Horse!1',
      });
      expect(decryptSourceSecret(findSourceByKey(dst.runtime.db, 'vault-src')!, TARGET_KEY)).toBe(
        'super-secret-bearer',
      );
    } finally {
      src.cleanup();
      dst.cleanup();
    }
  });

  test('supports selective import, merge preservation, replace scope, and guard warning', async () => {
    const src = createTestEnv(SOURCE_KEY);
    const dst = createTestEnv(TARGET_KEY);
    try {
      setMessageRetentionDays(src.runtime.db, 7);
      setGuardSettings(src.runtime.db, { enabled: true, threshold: 0.5, idleMs: 60_000 });
      createSource(
        src.runtime.db,
        {
          key: 'src-from-backup',
          name: 'From Backup',
          enabled: true,
          mode: 'pipeline',
          auth: { type: 'none' },
          trustedInternal: false,
          adapter: { type: 'generic_json', mapping: { contentPath: '$.text' } },
          rateLimit: { limit: 60, windowSeconds: 60 },
          dedupWindowSeconds: 300,
          reply: { ...SOURCE_REPLY_DEFAULTS },
        },
        SOURCE_KEY,
      );
      createSource(
        dst.runtime.db,
        {
          key: 'src-existing',
          name: 'Existing',
          enabled: true,
          mode: 'pipeline',
          auth: { type: 'none' },
          trustedInternal: false,
          adapter: { type: 'generic_json', mapping: { contentPath: '$.text' } },
          rateLimit: { limit: 60, windowSeconds: 60 },
          dedupWindowSeconds: 300,
          reply: { ...SOURCE_REPLY_DEFAULTS },
        },
        TARGET_KEY,
      );

      const rawJson = JSON.stringify(
        await exportBackup(src.runtime, {
          sections: ['sources', 'system_settings'],
          passphrase: TEST_PASSPHRASE,
        }),
      );

      // Merge only sources; system_settings untouched.
      const merged = await importBackup(dst.runtime, rawJson, {
        sections: ['sources'] as BackupSectionId[],
        mode: 'merge',
        passphrase: TEST_PASSPHRASE,
      });
      expect(merged.outcomes).toHaveLength(1);
      expect(findSourceByKey(dst.runtime.db, 'src-existing')).toBeDefined();
      expect(findSourceByKey(dst.runtime.db, 'src-from-backup')).toBeDefined();

      // Replace system_settings only; sources stay intact; Guard disabled with warning.
      const replaced = await importBackup(dst.runtime, rawJson, {
        sections: ['system_settings'],
        mode: 'replace',
        passphrase: TEST_PASSPHRASE,
      });
      expect(replaced.outcomes[0]).toMatchObject({
        id: 'system_settings',
        status: 'warning',
        warning: 'guard_model_missing',
      });
      expect(getGuardSettings(dst.runtime.db).enabled).toBe(false);
      expect(findSourceByKey(dst.runtime.db, 'src-existing')).toBeDefined();
    } finally {
      src.cleanup();
      dst.cleanup();
    }
  });

  test('mounts backup endpoints behind session auth with download headers', async () => {
    const env = createTestEnv(SOURCE_KEY);
    try {
      const app = createWebhookHubAdminApp(env.runtime);

      const unauth = await app.request('/api/backup/summary');
      expect(unauth.status).toBe(401);

      const login = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'test-password-1234' }),
      });
      expect(login.status).toBe(200);
      const cookie =
        login.headers
          .getSetCookie()
          .find((entry) => entry.startsWith('mg_session_webhook-hub='))
          ?.split(';')[0] ?? '';

      const missingPassRes = await app.request('/api/backup/export', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ sections: ['system_settings'] }),
      });
      expect(missingPassRes.status).toBe(400);

      const weakPassphrases = [
        'Ab1!abc', // fewer than 8 chars
        'backup!2026', // missing uppercase
        'BACKUP!2026', // missing lowercase
        'BackupTest!', // missing digit
        'BackupTest2026', // missing symbol
        'BackupTest 2026', // whitespace is not a symbol
      ];
      for (const weak of weakPassphrases) {
        const res = await app.request('/api/backup/export', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify({ sections: ['system_settings'], passphrase: weak }),
        });
        expect(res.status).toBe(400);
      }

      let weakErr: unknown;
      try {
        await exportBackup(env.runtime, {
          sections: ['system_settings'],
          passphrase: 'weakpassword',
        });
      } catch (err) {
        weakErr = err;
      }
      expect(weakErr).toMatchObject({ code: 'invalid_request' });

      const exportRes = await app.request('/api/backup/export', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ sections: ['system_settings'], passphrase: TEST_PASSPHRASE }),
      });
      expect(exportRes.status).toBe(200);
      expect(exportRes.headers.get('content-disposition')).toContain(
        'attachment; filename="message-gateway-backup-',
      );
      const payload = await exportRes.text();

      const previewRes = await app.request('/api/backup/preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ payload, passphrase: TEST_PASSPHRASE }),
      });
      expect(previewRes.status).toBe(200);
      const previewBody = (await previewRes.json()) as BackupPreviewResponse;
      expect(previewBody.encrypted).toBe(true);
      expect(previewBody.sections.map((s) => s.id)).toEqual(['system_settings']);

      const importRes = await app.request('/api/backup/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          payload,
          passphrase: TEST_PASSPHRASE,
          sections: ['system_settings'],
          mode: 'merge',
        }),
      });
      expect(importRes.status).toBe(200);
      const importBody = (await importRes.json()) as BackupImportResponse;
      expect(importBody.ok).toBe(true);
    } finally {
      env.cleanup();
    }
  });

  test('summarizes custom proxies, overrides global proxy, and normalizes custom modes to inherit', async () => {
    const src = createTestEnv(SOURCE_KEY);
    const dst = createTestEnv(TARGET_KEY);
    try {
      const nowIso = '2026-12-22T08:00:00.000Z';
      setDefaultProxyUrl(
        src.runtime.db,
        'http://user:pass@old-proxy.local:7890',
        Date.now(),
        SOURCE_KEY,
      );

      src.runtime.db.client
        .query(
          `INSERT INTO mail_accounts (
            id, name, provider_preset, email_address, imap_host, imap_port, imap_secure,
            username, secret_enc, auth_type, hub_source_key, folders_json, poll_interval_seconds,
            first_sync_policy, latest_n, body_max_chars, enabled, proxy_mode, proxy_url, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?),
                   (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'mail-custom',
          'Custom Mail',
          'custom',
          'a@example.com',
          'imap.example.com',
          993,
          1,
          'a@example.com',
          encryptSecret(
            JSON.stringify({ password: 'secret-a' }),
            SOURCE_KEY,
            mailAccountSecretAad('mail-custom'),
          ),
          'password',
          'mail-collector',
          '["INBOX"]',
          300,
          'future_only',
          10,
          8000,
          1,
          'custom',
          encryptStoredProxyUrl(
            'http://127.0.0.1:1080',
            SOURCE_KEY,
            mailAccountProxyAad('mail-custom'),
          ),
          nowIso,
          nowIso,
          'mail-direct',
          'Direct Mail',
          'custom',
          'b@example.com',
          'imap.lan',
          993,
          1,
          'b@example.com',
          encryptSecret(
            JSON.stringify({ password: 'secret-b' }),
            SOURCE_KEY,
            mailAccountSecretAad('mail-direct'),
          ),
          'password',
          'mail-collector',
          '["INBOX"]',
          300,
          'future_only',
          10,
          8000,
          1,
          'direct',
          null,
          nowIso,
          nowIso,
        );

      src.runtime.db.client
        .query(
          `INSERT INTO provider_accounts
           (id, provider_type, name, enabled, config_json, secret_enc, proxy_mode, proxy_url, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'prov-custom',
          'telegram',
          'TG Bot',
          1,
          '{}',
          encryptSecret('tg-token', SOURCE_KEY, providerAccountSecretAad('prov-custom')),
          'custom',
          encryptStoredProxyUrl(
            'http://127.0.0.1:1081',
            SOURCE_KEY,
            providerAccountProxyAad('prov-custom'),
          ),
          nowIso,
          nowIso,
        );

      createAiProvider(
        src.runtime.db,
        {
          name: 'Custom AI',
          baseUrl: 'https://api.example.com/v1',
          model: 'gpt-4o-mini',
          apiKey: 'sk-test',
          enabled: true,
          priority: 1,
          timeoutMs: 10_000,
          proxyMode: 'custom',
          proxyUrl: 'http://127.0.0.1:1082',
        },
        SOURCE_KEY,
      );

      setSystemOneConfig(
        src.runtime.db,
        {
          enabled: false,
          proxyMode: 'custom',
          proxyUrl: 'http://127.0.0.1:1083',
        },
        SOURCE_KEY,
      );

      const rawJson = JSON.stringify(
        await exportBackup(src.runtime, {
          sections: ['mail_accounts', 'chat_channels', 'ai_config', 'system_settings'],
          passphrase: TEST_PASSPHRASE,
        }),
      );

      const preview = await previewBackup(dst.runtime, rawJson, TEST_PASSPHRASE);
      expect(preview.proxySummary).toEqual({
        globalProxyUrl: 'http://***@old-proxy.local:7890',
        customCounts: {
          mailAccounts: 1,
          providerAccounts: 1,
          aiProviders: 1,
          systemOne: true,
        },
        totalCustomCount: 4,
      });

      let proxyChangedCalls = 0;
      const result = await importBackup(dst.runtime, rawJson, {
        sections: ['mail_accounts', 'chat_channels', 'ai_config'],
        mode: 'merge',
        passphrase: TEST_PASSPHRASE,
        proxyOverride: {
          globalProxyUrl: 'http://127.0.0.1:7890',
          normalizeCustomToGlobal: true,
        },
        onProxyChanged: () => {
          proxyChangedCalls += 1;
        },
      });

      expect(result.globalProxyApplied).toBe(true);
      expect(result.normalizedCustomProxyCount).toBe(4);
      expect(proxyChangedCalls).toBe(1);
      expect(getDefaultProxyUrl(dst.runtime.db, TARGET_KEY)).toBe('http://127.0.0.1:7890');

      const mailCustom = dst.runtime.db.client
        .query('SELECT proxy_mode, proxy_url FROM mail_accounts WHERE id = ?')
        .get('mail-custom') as { proxy_mode: string; proxy_url: string | null };
      expect(mailCustom).toEqual({ proxy_mode: 'inherit', proxy_url: null });

      const mailDirect = dst.runtime.db.client
        .query('SELECT proxy_mode, proxy_url FROM mail_accounts WHERE id = ?')
        .get('mail-direct') as { proxy_mode: string; proxy_url: string | null };
      expect(mailDirect).toEqual({ proxy_mode: 'direct', proxy_url: null });

      const prov = dst.runtime.db.client
        .query('SELECT proxy_mode, proxy_url FROM provider_accounts WHERE id = ?')
        .get('prov-custom') as { proxy_mode: string; proxy_url: string | null };
      expect(prov).toEqual({ proxy_mode: 'inherit', proxy_url: null });

      const aiProviders = listAiProviders(dst.runtime.db, TARGET_KEY);
      expect(aiProviders[0]?.proxyMode).toBe('inherit');
      expect(aiProviders[0]?.proxyUrl).toBeNull();

      const sysOne = getSystemOneConfig(dst.runtime.db, TARGET_KEY);
      expect(sysOne.proxyMode).toBe('inherit');
      expect(sysOne.proxyUrl).toBeNull();

      // Passing null explicitly overrides the backup's old global proxy to direct.
      await importBackup(dst.runtime, rawJson, {
        sections: ['system_settings'],
        mode: 'merge',
        passphrase: TEST_PASSPHRASE,
        proxyOverride: { globalProxyUrl: null, normalizeCustomToGlobal: true },
      });
      expect(getDefaultProxyUrl(dst.runtime.db, TARGET_KEY)).toBeNull();
    } finally {
      src.cleanup();
      dst.cleanup();
    }
  });

  test('preview surfaces currentGlobalProxyUrl and keepCurrentGlobal preserves host proxy across merge and replace', async () => {
    const src = createTestEnv(SOURCE_KEY);
    const dst = createTestEnv(TARGET_KEY);
    try {
      setDefaultProxyUrl(src.runtime.db, 'http://127.0.0.1:7890', Date.now(), SOURCE_KEY);
      setMessageRetentionDays(src.runtime.db, 7);
      setDefaultProxyUrl(
        dst.runtime.db,
        'http://ops:secret@10.254.254.254:7890',
        Date.now(),
        TARGET_KEY,
      );

      const rawJson = JSON.stringify(
        await exportBackup(src.runtime, {
          sections: ['system_settings'],
          passphrase: TEST_PASSPHRASE,
        }),
      );

      const preview = await previewBackup(dst.runtime, rawJson, TEST_PASSPHRASE);
      expect(preview.proxySummary?.globalProxyUrl).toBe('http://127.0.0.1:7890');
      expect(preview.proxySummary?.currentGlobalProxyUrl).toBe('http://***@10.254.254.254:7890');

      for (const mode of ['merge', 'replace'] as const) {
        const res = await importBackup(dst.runtime, rawJson, {
          sections: ['system_settings'],
          mode,
          passphrase: TEST_PASSPHRASE,
          proxyOverride: { keepCurrentGlobal: true, normalizeCustomToGlobal: false },
        });
        expect(res.ok).toBe(true);
        expect(res.globalProxyApplied).toBeUndefined();
        expect(getDefaultProxyUrl(dst.runtime.db, TARGET_KEY)).toBe(
          'http://ops:secret@10.254.254.254:7890',
        );
      }
    } finally {
      src.cleanup();
      dst.cleanup();
    }
  });

  test('probeHttpProxy reports invalid URLs, unreachable ports, HTTP 407, and success', async () => {
    const invalid = await probeHttpProxy('ftp://bad-proxy:21');
    expect(invalid.ok).toBe(false);
    expect(invalid.reachable).toBe(false);

    // Bind and immediately close a local port to get a deterministically unreachable endpoint.
    const tmp = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('ok') });
    const closedPort = tmp.port;
    await tmp.stop(true);
    const dead = await probeHttpProxy(`http://127.0.0.1:${closedPort}`, { tcpTimeoutMs: 500 });
    expect(dead.ok).toBe(false);
    expect(dead.reachable).toBe(false);

    const live = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('ok') });
    try {
      const authRequired = await probeHttpProxy(`http://127.0.0.1:${live.port}`, {
        fetchImpl: () => Promise.resolve(new Response(null, { status: 407 })),
      });
      expect(authRequired.ok).toBe(false);
      expect(authRequired.reachable).toBe(true);
      expect(authRequired.statusCode).toBe(407);

      const ok = await probeHttpProxy(`http://127.0.0.1:${live.port}`, {
        fetchImpl: () => Promise.resolve(new Response(null, { status: 204 })),
      });
      expect(ok.ok).toBe(true);
      expect(ok.reachable).toBe(true);
      expect(ok.statusCode).toBe(204);
    } finally {
      await live.stop(true);
    }
  });

  test('POST /api/backup/proxy/test probes decrypted backup global proxy without leaking secrets', async () => {
    const env = createTestEnv(SOURCE_KEY);
    try {
      setDefaultProxyUrl(
        env.runtime.db,
        'http://u:secret-pw@127.0.0.1:7890',
        Date.now(),
        SOURCE_KEY,
      );
      const payload = JSON.stringify(
        await exportBackup(env.runtime, {
          sections: ['system_settings'],
          passphrase: TEST_PASSPHRASE,
        }),
      );

      const app = new Hono();
      let probedUrl: string | undefined;
      registerAdminBackupRoutes(app, env.runtime, undefined, (url) => {
        probedUrl = url;
        return Promise.resolve({
          ok: true,
          proxyUrl: 'http://***@127.0.0.1:7890',
          reachable: true,
          latencyMs: 12,
          statusCode: 204,
        });
      });

      const res = await app.request('/api/backup/proxy/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          useBackupGlobal: true,
          payload,
          passphrase: TEST_PASSPHRASE,
        }),
      });
      expect(res.status).toBe(200);
      expect(probedUrl).toBe('http://u:secret-pw@127.0.0.1:7890');
      const body = (await res.json()) as { ok: boolean; proxyUrl: string; latencyMs: number };
      expect(body.ok).toBe(true);
      expect(body.proxyUrl).toBe('http://***@127.0.0.1:7890');
      expect(body.latencyMs).toBe(12);
    } finally {
      env.cleanup();
    }
  });

  test('auto-migrates legacy sources.source_type column away and ignores it on backup import', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mg-drop-source-type-'));
    try {
      const dbPath = path.join(dir, 'legacy.db');
      const initSql = readFileSync(
        path.join(import.meta.dir, '../src/db/migrations/0000_init.sql'),
        'utf8',
      );
      const rawDb = new Database(dbPath);
      rawDb.run(initSql);
      rawDb.run(
        'CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at numeric)',
      );
      rawDb
        .query('INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (?, ?)')
        .run('legacy-init', 1797375600000);
      rawDb
        .query(
          `INSERT INTO sources (id, key, name, enabled, source_type, mode, auth_type, adapter_type, created_at, updated_at)
           VALUES ('legacy-1', 'legacy-hook', 'Legacy Hook', 1, 'webhook', 'pipeline', 'none', 'generic_json', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
        )
        .run();
      rawDb.close();

      const migrated = openWebhookHubDatabase(dbPath);
      try {
        const cols = (
          migrated.client.query('PRAGMA table_info("sources")').all() as Array<{ name: string }>
        ).map((c) => c.name);
        expect(cols).not.toContain('source_type');

        const row = migrated.client
          .query('SELECT id, key, adapter_type FROM sources WHERE id = ?')
          .get('legacy-1') as { id: string; key: string; adapter_type: string } | null;
        expect(row).toEqual({
          id: 'legacy-1',
          key: 'legacy-hook',
          adapter_type: 'generic_json',
        });
      } finally {
        migrated.close();
      }

      const env = createTestEnv(TARGET_KEY);
      try {
        const oldBackup = JSON.stringify({
          format: 'message-gateway-backup',
          version: 1,
          encrypted: false,
          exportedAt: '2026-01-01T00:00:00.000Z',
          appVersion: '0.1.0',
          data: {
            sources: {
              sources: [
                {
                  id: 'old-1',
                  key: 'old-hook',
                  name: 'Old Hook',
                  enabled: 1,
                  source_type: 'email',
                  mode: 'pipeline',
                  auth_type: 'none',
                  auth_config_json: '{}',
                  secret_enc: null,
                  trusted_internal: 1,
                  adapter_type: 'generic_json',
                  adapter_config_json: '{"mapping":{"contentPath":"text"}}',
                  rate_limit_json: '{"limit":60,"windowSeconds":60}',
                  dedup_window_seconds: 300,
                  dedup_header_name: null,
                  reply_config_json:
                    '{"status":200,"headers":{},"body":{"ok":true},"bodyType":"json"}',
                  created_at: '2026-01-01T00:00:00.000Z',
                  updated_at: '2026-01-01T00:00:00.000Z',
                },
              ],
            },
          },
        });
        const imported = await importBackup(env.runtime, oldBackup, {
          sections: ['sources'],
          mode: 'merge',
        });
        expect(imported.ok).toBe(true);
        expect(imported.outcomes[0]).toEqual({
          id: 'sources',
          status: 'imported',
          importedCount: 1,
        });
      } finally {
        env.cleanup();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('reloads runtime network cache, enforces setting key whitelist, prunes replace orphans, and rejects FK violations', async () => {
    const env = createTestEnv(TARGET_KEY, [{ name: 'eth0', address: '192.168.1.10' }]);
    try {
      const client = env.runtime.db.client;
      const nowIso = '2026-12-22T08:00:00.000Z';
      env.runtime.network.markApplied({ host: '127.0.0.1', port: 3000 });

      // Seed an existing mail account + cursor + MFA setting.
      client
        .query(
          `INSERT INTO mail_accounts (
            id, name, provider_preset, email_address, imap_host, imap_port, imap_secure,
            username, auth_type, secret_enc, folders_json, poll_interval_seconds,
            first_sync_policy, latest_n, body_max_chars, enabled, proxy_mode, proxy_url,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'mail-old',
          'Old Mail',
          'custom',
          'old@example.com',
          'imap.example.com',
          993,
          1,
          'old@example.com',
          'password',
          encryptSecret('pw', TARGET_KEY, mailAccountSecretAad('mail-old')),
          '["INBOX"]',
          60,
          'future_only',
          20,
          8000,
          1,
          'direct',
          null,
          nowIso,
          nowIso,
        );
      client
        .query(
          `INSERT INTO mailbox_cursors (id, account_id, folder, uid_validity, last_uid, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run('cursor-1', 'mail-old', 'INBOX', 1, 42, nowIso, nowIso);
      writeSetting(env.runtime.db, AUTH_MFA_SETTING_KEY, { enabled: true }, Date.parse(nowIso));

      let mailRefreshCalls = 0;
      const backupPayload = JSON.stringify({
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        encrypted: false,
        exportedAt: nowIso,
        appVersion: '0.1.0',
        data: {
          network_ingress: {
            settings: {
              mode: 'loopback',
              port: 3999,
              interfaceName: null,
              address: null,
              customBindHost: null,
              externalBaseUrl: null,
            },
          },
          routing_rules: {
            routingRules: [],
            hubSettings: [
              { key: AUTH_MFA_SETTING_KEY, value: { enabled: false }, updatedAt: nowIso },
            ],
          },
          mail_accounts: {
            mailAccounts: [],
          },
          ai_config: {
            aiProviders: [],
            hubSettings: [
              {
                key: 'ai.systemOne',
                value: {
                  enabled: false,
                  baseUrl: 'http://127.0.0.1:8080',
                  model: 'systemone',
                  apiKeyEnc: 'foreign-stale-ciphertext',
                  proxyMode: 'direct',
                  proxyUrl: null,
                },
                updatedAt: nowIso,
              },
            ],
          },
        },
      });

      const imported = await importBackup(env.runtime, backupPayload, {
        sections: ['network_ingress', 'routing_rules', 'mail_accounts', 'ai_config'],
        mode: 'replace',
        onMailAccountsChanged: () => {
          mailRefreshCalls += 1;
        },
      });

      // Stale foreign apiKeyEnc without plaintext apiKey must be cleared to null.
      const sysOneRow = client
        .query(`SELECT value_json FROM webhook_hub_system_settings WHERE key = 'ai.systemOne'`)
        .get() as { value_json: string } | null;
      expect((JSON.parse(sysOneRow?.value_json ?? '{}') as { apiKeyEnc?: unknown }).apiKeyEnc).toBe(
        null,
      );

      // Network cache reloaded immediately -> restartRequired reflects changed port.
      expect(imported.restartRequired).toBe(true);
      expect(env.runtime.network.state().port).toBe(3999);
      expect(env.runtime.network.state().restartRequired).toBe(true);

      // Unknown setting key inside routing_rules was ignored -> MFA untouched.
      const mfaRow = client
        .query(`SELECT value_json FROM webhook_hub_system_settings WHERE key = ?`)
        .get(AUTH_MFA_SETTING_KEY) as { value_json: string } | null;
      expect(JSON.parse(mfaRow?.value_json ?? '{}')).toEqual({ enabled: true });

      // Replace-mode mail_accounts cleaned up orphaned mailbox_cursors & triggered refreshAll callback.
      const cursorCount = client.query(`SELECT COUNT(*) AS count FROM mailbox_cursors`).get() as {
        count: number;
      };
      expect(cursorCount.count).toBe(0);
      expect(mailRefreshCalls).toBe(1);

      // Corrupt backup with dangling FK rolls back cleanly.
      const corruptBackup = JSON.stringify({
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        encrypted: false,
        exportedAt: nowIso,
        appVersion: '0.1.0',
        data: {
          chat_channels: {
            providerAccounts: [],
            channelAliases: [
              {
                id: 'alias-1',
                alias: 'orphan-alias',
                display_name: 'Orphan',
                description: null,
                kind: 'destination',
                enabled: 1,
                created_at: nowIso,
                updated_at: nowIso,
              },
            ],
            channelBindings: [
              {
                id: 'bind-1',
                channel_alias_id: 'alias-1',
                provider_account_id: 'missing-provider',
                target_type: 'chat',
                target_id: '123',
                target_label: null,
                chat_kind: 'private',
                enabled: 1,
                created_at: nowIso,
                updated_at: nowIso,
              },
            ],
          },
        },
      });
      let fkError: unknown;
      try {
        await importBackup(env.runtime, corruptBackup, {
          sections: ['chat_channels'],
          mode: 'merge',
        });
      } catch (err) {
        fkError = err;
      }
      expect(fkError).toBeInstanceOf(Error);
      expect((fkError as Error).message).toMatch(/foreign key integrity/i);
      const aliasCount = client
        .query(`SELECT COUNT(*) AS count FROM channel_aliases WHERE id = 'alias-1'`)
        .get() as { count: number };
      expect(aliasCount.count).toBe(0);
    } finally {
      env.cleanup();
    }
  });
});
