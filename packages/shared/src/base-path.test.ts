import { describe, expect, test } from 'bun:test';
import { matchesBasePath, normalizeBasePath, stripBasePath, withBasePath } from './base-path';

describe('base-path helpers', () => {
  test('normalizeBasePath handles root, single, and nested prefixes', () => {
    expect(normalizeBasePath(undefined)).toBe('');
    expect(normalizeBasePath(null)).toBe('');
    expect(normalizeBasePath('')).toBe('');
    expect(normalizeBasePath('   ')).toBe('');
    expect(normalizeBasePath('/')).toBe('');
    expect(normalizeBasePath('console')).toBe('/console');
    expect(normalizeBasePath('/console')).toBe('/console');
    expect(normalizeBasePath('/console/')).toBe('/console');
    expect(normalizeBasePath('///tools/mg///')).toBe('/tools/mg');
  });

  test('normalizeBasePath rejects unsafe or malformed prefixes', () => {
    for (const bad of [
      '/console/../admin',
      '/console/./app',
      '/console//app',
      '/console?a=1',
      '/console#frag',
      '/console\\app',
      '/my console',
      '/console\n',
    ]) {
      expect(() => normalizeBasePath(bad)).toThrow(/Invalid base path/);
    }
  });

  test('withBasePath prefixes app-relative paths consistently', () => {
    expect(withBasePath('/api/health', '')).toBe('/api/health');
    expect(withBasePath('api/health', '')).toBe('/api/health');
    expect(withBasePath('/', '/console')).toBe('/console/');
    expect(withBasePath('/api/health', '/console/')).toBe('/console/api/health');
    expect(withBasePath('sources', 'tools/mg')).toBe('/tools/mg/sources');
  });

  test('matchesBasePath enforces segment boundaries', () => {
    expect(matchesBasePath('/', '')).toBe(true);
    expect(matchesBasePath('/anything', '')).toBe(true);
    expect(matchesBasePath('/console', '/console')).toBe(true);
    expect(matchesBasePath('/console/', '/console')).toBe(true);
    expect(matchesBasePath('/console/api/health', '/console')).toBe(true);
    expect(matchesBasePath('/console2', '/console')).toBe(false);
    expect(matchesBasePath('/console2/api/health', '/console')).toBe(false);
    expect(matchesBasePath('/api/health', '/console')).toBe(false);
  });

  test('stripBasePath removes matching prefix and preserves leading slash', () => {
    expect(stripBasePath('/sources', '')).toBe('/sources');
    expect(stripBasePath('', '')).toBe('/');
    expect(stripBasePath('/console', '/console')).toBe('/');
    expect(stripBasePath('/console/', '/console')).toBe('/');
    expect(stripBasePath('/console/settings/network', '/console')).toBe('/settings/network');
    expect(stripBasePath('/console2/settings', '/console')).toBe('/console2/settings');
  });
});
