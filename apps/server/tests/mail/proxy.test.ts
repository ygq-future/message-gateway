import { describe, expect, it } from 'bun:test';
import { openMailCollectorDatabase } from '../../src/mail/db';
import { ImapConnectionError } from '../../src/mail/imap/types';
import { GLOBAL_PROXY_SETTING_KEY, GLOBAL_PROXY_SETTINGS_TABLE } from '@mg/shared';
import {
  getStoredGlobalMailProxyUrl,
  normalizeMailProxyUrl,
  redactProxyCredentials,
  resolveMailProxyUrl,
  setGlobalMailProxyUrl,
} from '../../src/mail/proxy';

function expectProxyError(fn: () => unknown): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ImapConnectionError);
    expect((err as ImapConnectionError).code).toBe('proxy_error');
    return;
  }
  throw new Error('Expected a proxy configuration error');
}

describe('mail proxy configuration', () => {
  it('accepts only http and https proxy URLs', () => {
    expect(normalizeMailProxyUrl(' http://127.0.0.1:7890 ')).toBe('http://127.0.0.1:7890');
    expect(normalizeMailProxyUrl('https://proxy.example:8443')).toBe('https://proxy.example:8443');

    for (const raw of ['socks5://127.0.0.1:1080', 'ftp://proxy', 'not-a-url', '']) {
      expectProxyError(() => normalizeMailProxyUrl(raw));
    }
  });

  it('persists and clears the global proxy setting', () => {
    const db = openMailCollectorDatabase(':memory:');
    try {
      expect(getStoredGlobalMailProxyUrl(db)).toBeNull();
      expect(setGlobalMailProxyUrl(db, ' http://127.0.0.1:7890 ', 1_000)).toBe(
        'http://127.0.0.1:7890',
      );
      expect(getStoredGlobalMailProxyUrl(db)).toBe('http://127.0.0.1:7890');
      setGlobalMailProxyUrl(db, '', 2_000);
      expect(getStoredGlobalMailProxyUrl(db)).toBeNull();
    } finally {
      db.close();
    }
  });

  it('resolves inherit, direct and custom modes without ever falling back to direct', () => {
    expect(resolveMailProxyUrl('inherit', 'http://ignored:1', 'http://global:8080')).toBe(
      'http://global:8080',
    );
    expect(resolveMailProxyUrl('inherit', null, null)).toBeNull();
    expect(resolveMailProxyUrl('direct', 'http://account:1', 'http://global:8080')).toBeNull();
    expect(resolveMailProxyUrl('custom', ' http://account:8080 ', 'http://global:8080')).toBe(
      'http://account:8080',
    );

    expectProxyError(() => resolveMailProxyUrl('custom', null, 'http://global:8080'));
    expectProxyError(() => resolveMailProxyUrl('custom', 'socks5://proxy:1080', null));
    expectProxyError(() => resolveMailProxyUrl('unsupported', null, null));
  });

  it('fails closed when a stored global proxy is unusable', () => {
    const db = openMailCollectorDatabase(':memory:');
    try {
      db.client.run(
        `CREATE TABLE IF NOT EXISTS "${GLOBAL_PROXY_SETTINGS_TABLE}" (key TEXT PRIMARY KEY NOT NULL, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      );
      db.client
        .query(
          `INSERT INTO "${GLOBAL_PROXY_SETTINGS_TABLE}" (key, value_json, updated_at) VALUES (?, ?, ?)`,
        )
        .run(
          GLOBAL_PROXY_SETTING_KEY,
          JSON.stringify('socks5://127.0.0.1:1080'),
          '2026-12-12T00:00:00.000Z',
        );
      expectProxyError(() => resolveMailProxyUrl('inherit', null, getStoredGlobalMailProxyUrl(db)));
    } finally {
      db.close();
    }
  });

  it('redacts proxy credentials from diagnostics', () => {
    expect(redactProxyCredentials('CONNECT http://user:pass@proxy.example:8080 failed')).toBe(
      'CONNECT http://***@proxy.example:8080 failed',
    );
  });
});
