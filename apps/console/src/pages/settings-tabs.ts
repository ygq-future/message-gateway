export const SETTINGS_TABS = [
  'privacy',
  'redaction',
  'network',
  'account',
  'backup',
  'appearance',
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number];

export const SETTINGS_LAST_TAB_KEY = 'mg-settings-last-tab';

export function isSettingsTab(value: string): value is SettingsTab {
  return (SETTINGS_TABS as readonly string[]).includes(value);
}

export function readCachedSettingsTab(): SettingsTab {
  if (typeof window === 'undefined') return 'privacy';
  try {
    const stored = window.localStorage.getItem(SETTINGS_LAST_TAB_KEY);
    if (stored && isSettingsTab(stored)) return stored;
  } catch {
    // Ignore storage access failures in restricted browsing contexts.
  }
  return 'privacy';
}

export function writeCachedSettingsTab(tab: SettingsTab): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SETTINGS_LAST_TAB_KEY, tab);
  } catch {
    // Ignore storage access failures in restricted browsing contexts.
  }
}

export function resolveSettingsTabFromPath(pathname: string): SettingsTab | null {
  const segments = pathname.split('/').filter(Boolean);
  const first = (segments[0] ?? '').toLowerCase();
  if (first === 'redaction') return 'redaction';
  if (first === 'settings') {
    const sub = (segments[1] ?? '').toLowerCase();
    if (isSettingsTab(sub)) return sub;
    return null;
  }
  return null;
}

export function settingsTabPath(tab: SettingsTab): string {
  return `/settings/${tab}`;
}
