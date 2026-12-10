export const THEME_STORAGE_KEY = 'mg-theme';

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function parseThemeMode(raw: string | null | undefined): ThemeMode {
  return isThemeMode(raw) ? raw : 'system';
}

export function resolveTheme(mode: ThemeMode, systemPrefersDark: boolean): ResolvedTheme {
  if (mode === 'light') return 'light';
  if (mode === 'dark') return 'dark';
  return systemPrefersDark ? 'dark' : 'light';
}

export function nextThemeMode(current: ThemeMode): ThemeMode {
  if (current === 'system') return 'light';
  if (current === 'light') return 'dark';
  return 'system';
}

export function readStoredTheme(
  storage?: StorageLike | null,
  fallback: ThemeMode = 'system',
): ThemeMode {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!target) return fallback;
    const raw = target.getItem(THEME_STORAGE_KEY);
    return isThemeMode(raw) ? raw : fallback;
  } catch {
    return fallback;
  }
}

export function writeStoredTheme(mode: ThemeMode, storage?: StorageLike | null): void {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!target) return;
    target.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota/privacy-mode errors; theme still applies in memory.
  }
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function colorSchemeMetaContent(mode: ThemeMode): 'light' | 'dark' | 'light dark' {
  if (mode === 'light') return 'light';
  if (mode === 'dark') return 'dark';
  return 'light dark';
}

export function applyThemeToDocument(
  mode: ThemeMode,
  resolved: ResolvedTheme,
  doc?: Document | null,
): void {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!targetDoc) return;

  const root = targetDoc.documentElement;
  root.classList.toggle('dark', resolved === 'dark');
  root.classList.toggle('light', mode === 'light');
  root.dataset.theme = mode;
  root.dataset.resolvedTheme = resolved;

  const meta = targetDoc.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.setAttribute('content', colorSchemeMetaContent(mode));
  }
}

/**
 * Canonical inline anti-FOUC script source embedded in every app's index.html.
 */
export const THEME_ANTI_FOUC_SCRIPT = `(function(){try{var m=localStorage.getItem('mg-theme');var mode=(m==='light'||m==='dark'||m==='system')?m:'system';var dark=mode==='dark'||(mode==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);var r=document.documentElement;r.classList.toggle('dark',dark);r.classList.toggle('light',mode==='light');r.dataset.theme=mode;r.dataset.resolvedTheme=dark?'dark':'light';var meta=document.querySelector('meta[name="color-scheme"]');if(meta)meta.setAttribute('content',mode==='system'?'light dark':mode);var loc=localStorage.getItem('mg-locale');if(loc==='zh-CN'||loc==='en-US')r.lang=loc;}catch(e){}})();`;
