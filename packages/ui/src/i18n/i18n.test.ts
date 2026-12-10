import { describe, expect, test } from 'bun:test';
import type { StorageLike } from '../theme-core';
import {
  DEFAULT_LOCALE,
  DICTIONARY_NAMESPACES,
  LOCALE_STORAGE_KEY,
  applyLocaleToDocument,
  createTranslator,
  getCatalogKeys,
  interpolate,
  parseLocale,
  readStoredLocale,
  translateRaw,
  writeStoredLocale,
} from './core';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function extractPlaceholders(text: string): string[] {
  const matches = text.match(/\{([a-zA-Z0-9_]+)\}/g) ?? [];
  return [...new Set(matches)].sort();
}

describe('i18n core', () => {
  test('maintains 100% key and placeholder parity between zh-CN and en-US across all namespaces', () => {
    expect(Object.keys(DICTIONARY_NAMESPACES).sort()).toEqual([
      'collector',
      'common',
      'gateway',
      'hub',
    ]);

    const zhKeys = getCatalogKeys('zh-CN');
    const enKeys = getCatalogKeys('en-US');
    expect(zhKeys.length).toBeGreaterThan(40);
    expect(enKeys).toEqual(zhKeys);

    for (const key of zhKeys) {
      const zhVal = translateRaw('zh-CN', key);
      const enVal = translateRaw('en-US', key);
      expect(zhVal.trim().length).toBeGreaterThan(0);
      expect(enVal.trim().length).toBeGreaterThan(0);
      expect(extractPlaceholders(enVal)).toEqual(extractPlaceholders(zhVal));
    }
  });

  test('translates and interpolates typed parameters in both zh-CN and en-US', () => {
    const tZh = createTranslator('zh-CN');
    const tEn = createTranslator('en-US');

    expect(tZh('common.theme.dark')).toBe('深色');
    expect(tEn('common.theme.dark')).toBe('Dark');

    expect(tZh('common.wizard.stepOf', { current: 2, total: 4 })).toBe('第 2 / 4 步');
    expect(tEn('common.wizard.stepOf', { current: 2, total: 4 })).toBe('Step 2 of 4');

    expect(tZh('common.auth.passwordTooShort', { minLength: 8 })).toBe('密码长度至少需要 8 位');
    expect(tEn('common.auth.passwordTooShort', { minLength: 8 })).toBe(
      'Password must be at least 8 characters',
    );
  });

  test('handles missing placeholders and unknown keys gracefully via fallback', () => {
    expect(interpolate('Hello {name}, count={count}', { name: 'Alice' })).toBe(
      'Hello Alice, count={count}',
    );
    expect(translateRaw('en-US', 'nonexistent.missing.key')).toBe('nonexistent.missing.key');
    expect(translateRaw('zh-CN', 'nonexistent.missing.key')).toBe('nonexistent.missing.key');
  });

  test('parses locale, persists under mg-locale, and syncs documentElement.lang', () => {
    expect(DEFAULT_LOCALE).toBe('zh-CN');
    expect(parseLocale('en-US')).toBe('en-US');
    expect(parseLocale('zh-CN')).toBe('zh-CN');
    expect(parseLocale('fr-FR')).toBe('zh-CN');
    expect(parseLocale(null)).toBe('zh-CN');

    const storage = createMemoryStorage();
    expect(readStoredLocale(storage)).toBe('zh-CN');
    writeStoredLocale('en-US', storage);
    expect(storage.getItem(LOCALE_STORAGE_KEY)).toBe('en-US');
    expect(readStoredLocale(storage)).toBe('en-US');

    const fakeDoc = { documentElement: { lang: 'zh-CN' } } as unknown as Document;
    applyLocaleToDocument('en-US', fakeDoc);
    expect(fakeDoc.documentElement.lang).toBe('en-US');
  });
});
