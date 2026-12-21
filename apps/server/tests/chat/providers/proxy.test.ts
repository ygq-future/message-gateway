import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  openChatGatewayDatabase,
  providerAccounts,
  type ChatGatewayDbHandle,
} from '../../../src/chat/db';
import initSql from '../../../src/chat/db/migrations/0000_init.sql' with { type: 'text' };
import {
  resolveCreateProviderProxy,
  resolveProviderProxyPatch,
  resolveProviderProxyUrl,
} from '../../../src/chat/providers/proxy';
import { PushDeliveryError } from '../../../src/chat/providers/types';

const openHandles: ChatGatewayDbHandle[] = [];

afterEach(() => {
  while (openHandles.length > 0) {
    openHandles.pop()?.close();
  }
});

function expectProxyError(fn: () => unknown): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(PushDeliveryError);
    expect((err as PushDeliveryError).code).toBe('PROXY_CONFIG_ERROR');
    return;
  }
  throw new Error('Expected a proxy configuration error');
}

describe('provider proxy resolution', () => {
  it('resolves inherit, direct and custom modes without ever falling back to direct', () => {
    expect(resolveProviderProxyUrl('inherit', 'http://ignored:1', 'http://global:8080')).toBe(
      'http://global:8080',
    );
    expect(resolveProviderProxyUrl('inherit', 'http://account:1', null)).toBeNull();
    expect(resolveProviderProxyUrl('direct', 'http://account:1', 'http://global:8080')).toBeNull();
    expect(resolveProviderProxyUrl('custom', ' http://account:8080 ', 'http://global:8080')).toBe(
      'http://account:8080',
    );

    expectProxyError(() => resolveProviderProxyUrl('custom', null, 'http://global:8080'));
    expectProxyError(() => resolveProviderProxyUrl('custom', '   ', 'http://global:8080'));
    expectProxyError(() => resolveProviderProxyUrl('custom', 'socks5://proxy:1080', null));
    expectProxyError(() => resolveProviderProxyUrl('inherit', null, 'not-a-url'));
    expectProxyError(() => resolveProviderProxyUrl('unsupported', null, null));
  });

  it('infers custom mode from a bare URL on create and defaults to inherit otherwise', () => {
    expect(resolveCreateProviderProxy(undefined, undefined)).toEqual({
      ok: true,
      proxyMode: 'inherit',
      proxyUrl: null,
    });
    expect(resolveCreateProviderProxy(undefined, 'http://10.0.0.2:8080')).toEqual({
      ok: true,
      proxyMode: 'custom',
      proxyUrl: 'http://10.0.0.2:8080',
    });
    expect(resolveCreateProviderProxy('direct', 'http://ignored:1')).toEqual({
      ok: true,
      proxyMode: 'direct',
      proxyUrl: null,
    });
    expect(resolveCreateProviderProxy('custom', '')).toEqual({
      ok: false,
      error: 'Proxy URL is required when a custom proxy is selected',
    });
    expect(resolveCreateProviderProxy('custom', 'socks5://127.0.0.1:1080').ok).toBe(false);
  });

  it('clears a stale URL when leaving custom mode and requires one when entering it', () => {
    const existing = { proxyMode: 'custom', proxyUrl: 'http://10.0.0.2:8080' };
    expect(resolveProviderProxyPatch(existing, { proxyMode: 'inherit' })).toEqual({
      ok: true,
      proxyMode: 'inherit',
      proxyUrl: null,
    });
    expect(resolveProviderProxyPatch(existing, { proxyMode: 'direct' })).toEqual({
      ok: true,
      proxyMode: 'direct',
      proxyUrl: null,
    });
    expect(resolveProviderProxyPatch(existing, { proxyMode: 'custom' })).toEqual({
      ok: true,
      proxyMode: 'custom',
      proxyUrl: 'http://10.0.0.2:8080',
    });
    expect(
      resolveProviderProxyPatch({ proxyMode: 'inherit', proxyUrl: null }, { proxyMode: 'custom' })
        .ok,
    ).toBe(false);
    expect(
      resolveProviderProxyPatch(
        { proxyMode: 'inherit', proxyUrl: null },
        {
          proxyUrl: 'http://10.0.0.9:8080',
        },
      ),
    ).toEqual({ ok: true, proxyMode: 'custom', proxyUrl: 'http://10.0.0.9:8080' });
    expect(resolveProviderProxyPatch(existing, { proxyUrl: '' })).toEqual({
      ok: true,
      proxyMode: 'inherit',
      proxyUrl: null,
    });
  });

  it('honours unsaved console overrides when probing a stored account', () => {
    const existing = { proxyMode: 'inherit', proxyUrl: null };
    expect(resolveProviderProxyPatch(existing, {})).toEqual({
      ok: true,
      proxyMode: 'inherit',
      proxyUrl: null,
    });
    expect(resolveProviderProxyPatch(existing, { proxyMode: 'direct' })).toEqual({
      ok: true,
      proxyMode: 'direct',
      proxyUrl: null,
    });
    expect(
      resolveProviderProxyPatch(existing, {
        proxyMode: 'custom',
        proxyUrl: 'http://10.0.0.4:8080',
      }),
    ).toEqual({ ok: true, proxyMode: 'custom', proxyUrl: 'http://10.0.0.4:8080' });
    expect(resolveProviderProxyPatch(existing, { proxyMode: 'custom' }).ok).toBe(false);
  });
});

describe('provider proxy database upgrade', () => {
  it('defaults existing accounts to inherit and preserves rows that already pinned a proxy', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mg-gateway-migrate-'));
    const dbPath = path.join(dir, 'legacy.db');
    try {
      const client = new Database(dbPath, { create: true });
      for (const statement of initSql
        .split('--> statement-breakpoint')
        .map((chunk) => chunk.trim())
        .filter((chunk) => chunk.length > 0)) {
        client.run(statement);
      }
      client.run(
        'CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)',
      );
      client
        .query('INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)')
        .run('legacy-0000', 1_765_324_800_000);
      client
        .query(
          `INSERT INTO provider_accounts (
            id, provider_type, name, enabled, config_json, secret_enc, proxy_url, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'legacy-pinned',
          'telegram',
          'Legacy Pinned',
          1,
          '{}',
          'legacy-secret',
          'http://10.0.0.2:8080',
          '2026-12-01T00:00:00.000Z',
          '2026-12-01T00:00:00.000Z',
        );
      client
        .query(
          `INSERT INTO provider_accounts (
            id, provider_type, name, enabled, config_json, secret_enc, proxy_url, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'legacy-plain',
          'telegram',
          'Legacy Plain',
          1,
          '{}',
          'legacy-secret',
          null,
          '2026-12-01T00:00:00.000Z',
          '2026-12-01T00:00:00.000Z',
        );
      client.close();

      const handle = openChatGatewayDatabase(dbPath);
      const rows = (() => {
        try {
          return handle.db.select().from(providerAccounts).all();
        } finally {
          handle.close();
        }
      })();
      expect(rows.find((row) => row.id === 'legacy-pinned')?.proxyMode).toBe('custom');
      expect(rows.find((row) => row.id === 'legacy-plain')?.proxyMode).toBe('inherit');

      expect(
        resolveProviderProxyUrl(
          rows.find((row) => row.id === 'legacy-pinned')?.proxyMode ?? '',
          rows.find((row) => row.id === 'legacy-pinned')?.proxyUrl ?? null,
          'http://global:8080',
        ),
      ).toBe('http://10.0.0.2:8080');
      expect(
        resolveProviderProxyUrl(
          rows.find((row) => row.id === 'legacy-plain')?.proxyMode ?? '',
          rows.find((row) => row.id === 'legacy-plain')?.proxyUrl ?? null,
          'http://global:8080',
        ),
      ).toBe('http://global:8080');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
