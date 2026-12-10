import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, test } from 'bun:test';
import {
  THEME_ANTI_FOUC_SCRIPT,
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  colorSchemeMetaContent,
  nextThemeMode,
  parseThemeMode,
  readStoredTheme,
  resolveTheme,
  writeStoredTheme,
  type StorageLike,
} from './theme-core';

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

describe('theme-core', () => {
  test('parses valid theme modes and defaults invalid values to system', () => {
    expect(parseThemeMode('light')).toBe('light');
    expect(parseThemeMode('dark')).toBe('dark');
    expect(parseThemeMode('system')).toBe('system');
    expect(parseThemeMode(null)).toBe('system');
    expect(parseThemeMode(undefined)).toBe('system');
    expect(parseThemeMode('sepia')).toBe('system');
  });

  test('resolves explicit and system themes accurately', () => {
    expect(resolveTheme('light', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('dark', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('system', true)).toBe('dark');
  });

  test('cycles through system -> light -> dark -> system deterministically', () => {
    expect(nextThemeMode('system')).toBe('light');
    expect(nextThemeMode('light')).toBe('dark');
    expect(nextThemeMode('dark')).toBe('system');
  });

  test('maps theme mode to meta color-scheme content', () => {
    expect(colorSchemeMetaContent('light')).toBe('light');
    expect(colorSchemeMetaContent('dark')).toBe('dark');
    expect(colorSchemeMetaContent('system')).toBe('light dark');
  });

  test('reads and writes theme mode via mg-theme storage key and tolerates throwing storage', () => {
    const storage = createMemoryStorage();
    expect(readStoredTheme(storage)).toBe('system');

    writeStoredTheme('dark', storage);
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(readStoredTheme(storage)).toBe('dark');

    const brokenStorage: StorageLike = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readStoredTheme(brokenStorage)).toBe('system');
    expect(() => writeStoredTheme('light', brokenStorage)).not.toThrow();
  });

  test('applies class, dataset, and color-scheme meta attributes to document', () => {
    const classes = new Set<string>();
    const dataset: Record<string, string> = {};
    let metaContent = 'light dark';

    const fakeDoc = {
      documentElement: {
        classList: {
          toggle(token: string, force?: boolean) {
            if (force) classes.add(token);
            else classes.delete(token);
            return classes.has(token);
          },
        },
        dataset,
      },
      querySelector(selector: string) {
        if (selector === 'meta[name="color-scheme"]') {
          return {
            setAttribute(_name: string, value: string) {
              metaContent = value;
            },
          };
        }
        return null;
      },
    } as unknown as Document;

    applyThemeToDocument('dark', 'dark', fakeDoc);
    expect(classes.has('dark')).toBe(true);
    expect(classes.has('light')).toBe(false);
    expect(dataset.theme).toBe('dark');
    expect(dataset.resolvedTheme).toBe('dark');
    expect(metaContent).toBe('dark');

    applyThemeToDocument('light', 'light', fakeDoc);
    expect(classes.has('dark')).toBe(false);
    expect(classes.has('light')).toBe(true);
    expect(dataset.theme).toBe('light');
    expect(dataset.resolvedTheme).toBe('light');
    expect(metaContent).toBe('light');

    applyThemeToDocument('system', 'dark', fakeDoc);
    expect(classes.has('dark')).toBe(true);
    expect(classes.has('light')).toBe(false);
    expect(dataset.theme).toBe('system');
    expect(dataset.resolvedTheme).toBe('dark');
    expect(metaContent).toBe('light dark');
  });

  test('anti-FOUC inline script applies stored theme and locale before hydration', () => {
    const classes = new Set<string>();
    const dataset: Record<string, string> = {};
    let metaContent = 'light dark';
    let htmlLang = 'zh-CN';

    const fakeRoot = {
      classList: {
        toggle(token: string, force?: boolean) {
          if (force) classes.add(token);
          else classes.delete(token);
          return classes.has(token);
        },
      },
      dataset,
      get lang() {
        return htmlLang;
      },
      set lang(v: string) {
        htmlLang = v;
      },
    };

    const fakeDoc = {
      documentElement: fakeRoot,
      querySelector: () => ({
        setAttribute: (_k: string, v: string) => {
          metaContent = v;
        },
      }),
    };

    // Stored explicit dark overrides light OS
    vm.runInNewContext(THEME_ANTI_FOUC_SCRIPT, {
      window: { matchMedia: () => ({ matches: false }) },
      document: fakeDoc,
      localStorage: createMemoryStorage({ 'mg-theme': 'dark', 'mg-locale': 'en-US' }),
    });
    expect(classes.has('dark')).toBe(true);
    expect(dataset.theme).toBe('dark');
    expect(metaContent).toBe('dark');
    expect(htmlLang).toBe('en-US');

    // System mode follows dark OS
    vm.runInNewContext(THEME_ANTI_FOUC_SCRIPT, {
      window: { matchMedia: () => ({ matches: true }) },
      document: fakeDoc,
      localStorage: createMemoryStorage({ 'mg-theme': 'system' }),
    });
    expect(classes.has('dark')).toBe(true);
    expect(dataset.theme).toBe('system');
    expect(dataset.resolvedTheme).toBe('dark');
    expect(metaContent).toBe('light dark');
  });

  test('all three app index.html files embed an anti-FOUC script matching canonical behavior', () => {
    const apps = ['mail-collector', 'webhook-hub', 'chat-gateway'];
    const normalizedScripts: string[] = [];

    for (const app of apps) {
      const htmlPath = path.resolve(import.meta.dir, `../../../apps/${app}/src/web/index.html`);
      const html = readFileSync(htmlPath, 'utf8');
      expect(html).toContain('<meta name="color-scheme" content="light dark" />');

      const match = html.match(/<script>([\s\S]*?)<\/script>/);
      expect(match).not.toBeNull();
      const scriptBody = match?.[1] ?? '';
      normalizedScripts.push(scriptBody.replace(/\s+/g, ' ').trim());

      const classes = new Set<string>();
      const dataset: Record<string, string> = {};
      let metaContent = 'light dark';
      let htmlLang = 'zh-CN';
      const fakeDoc = {
        documentElement: {
          classList: {
            toggle(token: string, force?: boolean) {
              if (force) classes.add(token);
              else classes.delete(token);
              return classes.has(token);
            },
          },
          dataset,
          get lang() {
            return htmlLang;
          },
          set lang(v: string) {
            htmlLang = v;
          },
        },
        querySelector: () => ({
          setAttribute: (_k: string, v: string) => {
            metaContent = v;
          },
        }),
      };

      vm.runInNewContext(scriptBody, {
        window: { matchMedia: () => ({ matches: false }) },
        document: fakeDoc,
        localStorage: createMemoryStorage({ 'mg-theme': 'dark', 'mg-locale': 'en-US' }),
      });
      expect(classes.has('dark')).toBe(true);
      expect(dataset.theme).toBe('dark');
      expect(metaContent).toBe('dark');
      expect(htmlLang).toBe('en-US');
    }

    expect(normalizedScripts[0]).toBe(normalizedScripts[1]);
    expect(normalizedScripts[1]).toBe(normalizedScripts[2]);
  });

  test('forbids hardcoded colors and non-token Tailwind color utilities across UI and web sources', () => {
    const repoRoot = path.resolve(import.meta.dir, '../../..');
    const scanRoots = [
      'packages/ui/src',
      'apps/mail-collector/src/web',
      'apps/webhook-hub/src/web',
      'apps/chat-gateway/src/web',
    ];
    const forbiddenColorPattern =
      /(#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch)\(|\b(?:bg|text|border|ring|fill|stroke|outline|shadow|from|to|via)-(?:black|white|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)\b)/;

    const violations: string[] = [];
    for (const relRoot of scanRoots) {
      const absRoot = path.join(repoRoot, relRoot);
      for (const relFile of new Bun.Glob('**/*.{ts,tsx}').scanSync(absRoot)) {
        if (relFile.endsWith('.test.ts') || relFile.endsWith('.test.tsx')) continue;
        const fullPath = path.join(absRoot, relFile);
        const content = readFileSync(fullPath, 'utf8');
        const match = content.match(forbiddenColorPattern);
        if (match) {
          violations.push(`${relRoot}/${relFile}: ${match[0]}`);
        }
      }
    }

    expect(violations).toEqual([]);

    const tokensCss = readFileSync(path.resolve(import.meta.dir, 'tokens.css'), 'utf8');
    const lightTokens = [...tokensCss.matchAll(/(--mg-[a-z-]+)-light:/g)].map((m) => m[1]).sort();
    const darkTokens = [...tokensCss.matchAll(/(--mg-[a-z-]+)-dark:/g)].map((m) => m[1]).sort();
    expect(lightTokens.length).toBeGreaterThan(20);
    expect(darkTokens).toEqual(lightTokens);

    for (const token of lightTokens) {
      expect(tokensCss).toContain(`${token}: var(${token}-light);`);
      expect(tokensCss).toContain(`${token}: var(${token}-dark);`);
    }
  });
});
