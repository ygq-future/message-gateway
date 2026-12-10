import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Languages } from 'lucide-react';
import { cn } from '../cn';
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  applyLocaleToDocument,
  createTranslator,
  parseLocale,
  readStoredLocale,
  writeStoredLocale,
  type Locale,
  type TranslateFn,
} from './core';

export {
  DEFAULT_LOCALE,
  DICTIONARY_NAMESPACES,
  LOCALE_STORAGE_KEY,
  SUPPORTED_LOCALES,
  applyLocaleToDocument,
  createTranslator,
  getCatalogKeys,
  interpolate,
  isLocale,
  parseLocale,
  readStoredLocale,
  translateRaw,
  writeStoredLocale,
  type I18nNamespace,
  type Locale,
  type TranslateFn,
  type TranslationCatalog,
  type TranslationKey,
  type TranslationParams,
} from './core';
export type { ExtractPlaceholders, VerifyLocaleDict } from './dictionaries/types';

export interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  t: TranslateFn;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  children: ReactNode;
  defaultLocale?: Locale;
}

export function I18nProvider({ children, defaultLocale = DEFAULT_LOCALE }: I18nProviderProps) {
  const [locale, setLocaleState] = useState<Locale>(() =>
    readStoredLocale(undefined, defaultLocale),
  );

  useEffect(() => {
    applyLocaleToDocument(locale);
  }, [locale]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== LOCALE_STORAGE_KEY) return;
      setLocaleState(parseLocale(event.newValue));
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    writeStoredLocale(next);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((current) => {
      const next: Locale = current === 'zh-CN' ? 'en-US' : 'zh-CN';
      writeStoredLocale(next);
      return next;
    });
  }, []);

  const t = useMemo(() => createTranslator(locale), [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      toggleLocale,
      t,
    }),
    [locale, setLocale, toggleLocale, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within an I18nProvider');
  }
  return ctx;
}

export interface LocaleToggleProps {
  variant?: 'compact' | 'segmented';
  className?: string;
}

export function LocaleToggle({ variant = 'compact', className }: LocaleToggleProps) {
  const { locale, setLocale, toggleLocale, t } = useI18n();

  if (variant === 'segmented') {
    const options: ReadonlyArray<{ value: Locale; label: string }> = [
      { value: 'zh-CN', label: t('common.locale.zhCN') },
      { value: 'en-US', label: t('common.locale.enUS') },
    ];
    return (
      <div
        role="radiogroup"
        aria-label={t('common.locale.label')}
        className={cn(
          'inline-flex items-center rounded-md border border-border bg-subtle p-0.5',
          className,
        )}
      >
        {options.map((option) => {
          const active = locale === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setLocale(option.value)}
              className={cn(
                'inline-flex min-h-8 items-center rounded-[5px] px-2.5 text-xs font-medium transition-colors',
                active ? 'bg-surface text-fg shadow-2xs' : 'text-fg-muted hover:text-fg',
              )}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    );
  }

  const nextLabel = locale === 'zh-CN' ? t('common.locale.enUS') : t('common.locale.zhCN');
  const shortLabel = locale === 'zh-CN' ? t('common.locale.shortZh') : t('common.locale.shortEn');

  return (
    <button
      type="button"
      onClick={toggleLocale}
      aria-label={`${t('common.locale.label')}: ${nextLabel}`}
      title={nextLabel}
      className={cn(
        'inline-flex min-h-10 min-w-10 items-center justify-center gap-1 rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-fg-muted transition-colors hover:border-border-strong hover:bg-subtle hover:text-fg md:min-h-8 md:min-w-8',
        className,
      )}
    >
      <Languages className="size-4 shrink-0 md:size-3.5" aria-hidden="true" />
      <span className="font-mono text-[11px]">{shortLabel}</span>
    </button>
  );
}
