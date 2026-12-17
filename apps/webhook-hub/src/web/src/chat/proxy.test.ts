import { describe, expect, it } from 'bun:test';
import {
  buildProviderProxyPayload,
  isValidProviderProxyUrl,
  providerProxyModeOf,
  redactProxyUrlCredentials,
} from './proxy';

describe('provider proxy form helpers', () => {
  it('never sends a stale URL behind inherit or direct', () => {
    expect(buildProviderProxyPayload('inherit', 'http://ignored:1')).toEqual({
      proxyMode: 'inherit',
      proxyUrl: null,
    });
    expect(buildProviderProxyPayload('direct', 'http://ignored:1')).toEqual({
      proxyMode: 'direct',
      proxyUrl: null,
    });
    expect(buildProviderProxyPayload('custom', ' http://127.0.0.1:7890 ')).toEqual({
      proxyMode: 'custom',
      proxyUrl: 'http://127.0.0.1:7890',
    });
  });

  it('resolves legacy accounts that predate the proxyMode column', () => {
    expect(providerProxyModeOf({ proxyMode: 'direct', proxyUrl: null })).toBe('direct');
    expect(providerProxyModeOf({ proxyMode: 'custom', proxyUrl: null })).toBe('custom');
    expect(providerProxyModeOf({ proxyUrl: 'http://10.0.0.2:8080' })).toBe('custom');
    expect(providerProxyModeOf({ proxyUrl: null })).toBe('inherit');
  });

  it('validates only http(s) proxy URLs and redacts credentials in hints', () => {
    expect(isValidProviderProxyUrl('https://proxy.example:8443')).toBe(true);
    expect(isValidProviderProxyUrl('socks5://proxy:1080')).toBe(false);
    expect(isValidProviderProxyUrl('   ')).toBe(false);
    expect(redactProxyUrlCredentials('http://user:pass@proxy:8080')).toBe('http://***@proxy:8080');
  });
});
