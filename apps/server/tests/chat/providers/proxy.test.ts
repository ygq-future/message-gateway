import { afterEach, describe, expect, it } from 'bun:test';
import { type ChatGatewayDbHandle } from '../../../src/chat/db';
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
