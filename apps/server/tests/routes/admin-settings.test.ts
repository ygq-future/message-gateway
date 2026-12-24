import { describe, expect, it } from 'bun:test';
import { systemSettings } from '../../src/db';
import { getDefaultProxyUrl, OUTBOUND_PROXY_SETTING_KEY } from '../../src/settings';
import { adminCookieHeader, createTestAdminApp, createTestRuntime } from '../testing';

const NOW_MS = 1_700_000_000_000;
const PROXY = 'http://127.0.0.1:7890';

interface SettingsEnvelope {
  ok: boolean;
  defaultProxyUrl: string | null;
  error?: string;
}

function adminHeaders(): Record<string, string> {
  return {
    'content-type': 'application/json',
    cookie: adminCookieHeader(NOW_MS),
  };
}

describe('Hub settings proxy API', () => {
  it('defaults to a direct connection and persists a global HTTP proxy', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const initial = (await (
        await app.request('/api/settings', { headers: adminHeaders() })
      ).json()) as SettingsEnvelope;
      expect(initial.defaultProxyUrl).toBeNull();

      const saved = await app.request('/api/settings', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ defaultProxyUrl: PROXY }),
      });
      expect(saved.status).toBe(200);
      expect(((await saved.json()) as SettingsEnvelope).defaultProxyUrl).toBe(PROXY);
      expect(getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey)).toBe(PROXY);

      const reloaded = (await (
        await app.request('/api/settings', { headers: adminHeaders() })
      ).json()) as SettingsEnvelope;
      expect(reloaded.defaultProxyUrl).toBe(PROXY);
    } finally {
      runtime.close();
    }
  });

  it('clears the proxy with a blank string or null and rejects non-http schemes', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      await app.request('/api/settings', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ defaultProxyUrl: PROXY }),
      });

      const cleared = await app.request('/api/settings', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ defaultProxyUrl: '' }),
      });
      expect(cleared.status).toBe(200);
      expect(((await cleared.json()) as SettingsEnvelope).defaultProxyUrl).toBeNull();
      expect(getDefaultProxyUrl(runtime.db)).toBeNull();

      await app.request('/api/settings', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ defaultProxyUrl: PROXY }),
      });
      const clearedNull = await app.request('/api/settings', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ defaultProxyUrl: null }),
      });
      expect(((await clearedNull.json()) as SettingsEnvelope).defaultProxyUrl).toBeNull();

      for (const invalid of ['socks5://127.0.0.1:1080', 'not a url', 'http://']) {
        const rejected = await app.request('/api/settings', {
          method: 'PUT',
          headers: adminHeaders(),
          body: JSON.stringify({ defaultProxyUrl: invalid }),
        });
        expect(rejected.status).toBe(400);
      }
      expect(getDefaultProxyUrl(runtime.db)).toBeNull();
    } finally {
      runtime.close();
    }
  });

  it('ignores an unreadable stored proxy instead of breaking the settings API', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      runtime.db.db
        .insert(systemSettings)
        .values({
          key: OUTBOUND_PROXY_SETTING_KEY,
          valueJson: JSON.stringify('ftp://proxy.local'),
          updatedAt: new Date(NOW_MS).toISOString(),
        })
        .onConflictDoUpdate({
          target: systemSettings.key,
          set: { valueJson: JSON.stringify('ftp://proxy.local') },
        })
        .run();

      expect(getDefaultProxyUrl(runtime.db)).toBeNull();
      const app = createTestAdminApp(runtime);
      const res = (await (
        await app.request('/api/settings', { headers: adminHeaders() })
      ).json()) as SettingsEnvelope;
      expect(res.defaultProxyUrl).toBeNull();

      // Clearing with null overwrites the unreadable stored row instead of no-oping.
      const cleared = await app.request('/api/settings', {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ defaultProxyUrl: null }),
      });
      expect(cleared.status).toBe(200);
      const storedRow = runtime.db.client
        .query('SELECT value_json FROM webhook_hub_system_settings WHERE key = ?')
        .get(OUTBOUND_PROXY_SETTING_KEY) as { value_json: string } | null;
      expect(storedRow?.value_json).toBe('null');
    } finally {
      runtime.close();
    }
  });
});
