import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { cn } from './cn';
import { useI18n } from './i18n';
import {
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  getSystemPrefersDark,
  nextThemeMode,
  parseThemeMode,
  readStoredTheme,
  resolveTheme,
  writeStoredTheme,
  type ResolvedTheme,
  type ThemeMode,
} from './theme-core';

export {
  THEME_ANTI_FOUC_SCRIPT,
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  colorSchemeMetaContent,
  getSystemPrefersDark,
  isThemeMode,
  nextThemeMode,
  parseThemeMode,
  readStoredTheme,
  resolveTheme,
  writeStoredTheme,
  type ResolvedTheme,
  type StorageLike,
  type ThemeMode,
} from './theme-core';

export interface ThemeContextValue {
  theme: ThemeMode;
  resolvedTheme: ResolvedTheme;
  systemPrefersDark: boolean;
  setTheme: (mode: ThemeMode) => void;
  cycleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export interface ThemeProviderProps {
  children: ReactNode;
  defaultTheme?: ThemeMode;
}

export function ThemeProvider({ children, defaultTheme = 'system' }: ThemeProviderProps) {
  const [theme, setThemeState] = useState<ThemeMode>(() =>
    readStoredTheme(undefined, defaultTheme),
  );
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => getSystemPrefersDark());

  const resolvedTheme = useMemo(
    () => resolveTheme(theme, systemPrefersDark),
    [theme, systemPrefersDark],
  );

  useEffect(() => {
    applyThemeToDocument(theme, resolvedTheme);
  }, [theme, resolvedTheme]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => {
      setSystemPrefersDark(event.matches);
    };
    mq.addEventListener('change', onChange);
    return () => {
      mq.removeEventListener('change', onChange);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      setThemeState(parseThemeMode(event.newValue));
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setTheme = useCallback((mode: ThemeMode) => {
    setThemeState(mode);
    writeStoredTheme(mode);
  }, []);

  const cycleTheme = useCallback(() => {
    setThemeState((current) => {
      const next = nextThemeMode(current);
      writeStoredTheme(next);
      return next;
    });
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      resolvedTheme,
      systemPrefersDark,
      setTheme,
      cycleTheme,
    }),
    [theme, resolvedTheme, systemPrefersDark, setTheme, cycleTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return ctx;
}

export interface ThemeToggleProps {
  variant?: 'compact' | 'segmented';
  className?: string;
}

export function ThemeToggle({ variant = 'compact', className }: ThemeToggleProps) {
  const { theme, resolvedTheme, setTheme, cycleTheme } = useTheme();
  const { t } = useI18n();

  if (variant === 'segmented') {
    const options: ReadonlyArray<{
      mode: ThemeMode;
      label: string;
      icon: typeof Sun;
    }> = [
      { mode: 'light', label: t('common.theme.light'), icon: Sun },
      { mode: 'dark', label: t('common.theme.dark'), icon: Moon },
      { mode: 'system', label: t('common.theme.system'), icon: Monitor },
    ];

    return (
      <div
        role="radiogroup"
        aria-label={t('common.theme.label')}
        className={cn(
          'inline-flex items-center rounded-md border border-border bg-subtle p-0.5',
          className,
        )}
      >
        {options.map(({ mode, label, icon: Icon }) => {
          const active = theme === mode;
          return (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setTheme(mode)}
              className={cn(
                'inline-flex min-h-8 items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium transition-colors',
                active ? 'bg-surface text-fg shadow-2xs' : 'text-fg-muted hover:text-fg',
              )}
            >
              <Icon className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  const labelByMode: Record<ThemeMode, string> = {
    light: t('common.theme.light'),
    dark: t('common.theme.dark'),
    system: t('common.theme.systemResolved', {
      resolved: resolvedTheme === 'dark' ? t('common.theme.dark') : t('common.theme.light'),
    }),
  };

  const Icon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor;

  return (
    <button
      type="button"
      onClick={cycleTheme}
      aria-label={`${t('common.theme.label')}: ${labelByMode[theme]}`}
      title={labelByMode[theme]}
      className={cn(
        'inline-flex min-h-10 min-w-10 items-center justify-center gap-1.5 rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-fg-muted transition-colors hover:border-border-strong hover:bg-subtle hover:text-fg md:min-h-8 md:min-w-8',
        className,
      )}
    >
      <Icon className="size-4 shrink-0 md:size-3.5" aria-hidden="true" />
      <span className="hidden xl:inline">{labelByMode[theme]}</span>
    </button>
  );
}
