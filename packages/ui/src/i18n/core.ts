import type { StorageLike } from '../theme-core';
import { collectorDictionary } from './dictionaries/collector';
import { commonDictionary } from './dictionaries/common';
import { gatewayDictionary } from './dictionaries/gateway';
import { hubDictionary } from './dictionaries/hub';
import type { ExtractPlaceholders } from './dictionaries/types';

export const LOCALE_STORAGE_KEY = 'mg-locale';
export const DEFAULT_LOCALE = 'zh-CN' as const;

export const SUPPORTED_LOCALES = ['zh-CN', 'en-US'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DICTIONARY_NAMESPACES = {
  common: commonDictionary,
  collector: collectorDictionary,
  hub: hubDictionary,
  gateway: gatewayDictionary,
} as const;

export type I18nNamespace = keyof typeof DICTIONARY_NAMESPACES;

type NamespaceMap<L extends Locale> = {
  [NS in I18nNamespace]: (typeof DICTIONARY_NAMESPACES)[NS][L];
};

type FlattenNamespace<NS extends string, Dict extends Record<string, string>> = {
  [K in keyof Dict & string as `${NS}.${K}`]: Dict[K];
};

type UnionToIntersection<U> = (U extends unknown ? (arg: U) => void : never) extends (
  arg: infer I,
) => void
  ? I
  : never;

export type TranslationCatalog = UnionToIntersection<
  {
    [NS in I18nNamespace]: FlattenNamespace<NS, NamespaceMap<'zh-CN'>[NS]>;
  }[I18nNamespace]
>;

export type TranslationKey = keyof TranslationCatalog;

export type TranslationParams<K extends TranslationKey> =
  ExtractPlaceholders<TranslationCatalog[K]> extends never
    ? undefined
    : Record<ExtractPlaceholders<TranslationCatalog[K]>, string | number>;

export type TranslateFn = <K extends TranslationKey>(
  key: K,
  ...args: ExtractPlaceholders<TranslationCatalog[K]> extends never
    ? []
    : [params: Record<ExtractPlaceholders<TranslationCatalog[K]>, string | number>]
) => string;

function buildCatalog(locale: Locale): Record<string, string> {
  const result: Record<string, string> = {};
  for (const ns of Object.keys(DICTIONARY_NAMESPACES) as I18nNamespace[]) {
    const entries = DICTIONARY_NAMESPACES[ns][locale];
    for (const [k, v] of Object.entries(entries)) {
      result[`${ns}.${k}`] = v;
    }
  }
  return result;
}

const CATALOGS: Record<Locale, Record<string, string>> = {
  'zh-CN': buildCatalog('zh-CN'),
  'en-US': buildCatalog('en-US'),
};

export function isLocale(value: unknown): value is Locale {
  return value === 'zh-CN' || value === 'en-US';
}

export function parseLocale(raw: string | null | undefined): Locale {
  return isLocale(raw) ? raw : DEFAULT_LOCALE;
}

export function interpolate(
  template: string,
  params?: Readonly<Record<string, string | number>>,
): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

export function translateRaw(
  locale: Locale,
  key: string,
  params?: Readonly<Record<string, string | number>>,
): string {
  const primary = CATALOGS[locale]?.[key];
  const fallback = CATALOGS[DEFAULT_LOCALE][key];
  const template = primary ?? fallback ?? key;
  return interpolate(template, params);
}

export function createTranslator(locale: Locale): TranslateFn {
  return (key, ...args) => translateRaw(locale, key, args[0]);
}

export function readStoredLocale(
  storage?: StorageLike | null,
  fallback: Locale = DEFAULT_LOCALE,
): Locale {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!target) return fallback;
    const raw = target.getItem(LOCALE_STORAGE_KEY);
    return isLocale(raw) ? raw : fallback;
  } catch {
    return fallback;
  }
}

export function writeStoredLocale(locale: Locale, storage?: StorageLike | null): void {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!target) return;
    target.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage errors in privacy-restricted environments.
  }
}

export function applyLocaleToDocument(locale: Locale, doc?: Document | null): void {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!targetDoc) return;
  targetDoc.documentElement.lang = locale;
}

export function getCatalogKeys(locale: Locale): string[] {
  return Object.keys(CATALOGS[locale]).sort();
}
