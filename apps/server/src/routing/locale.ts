import { DEFAULT_PUSH_LOCALE } from '@mg/shared/contracts';
import type { WebhookHubDbHandle } from '../db';
import { readSetting, writeSetting } from '../settings';
import { PUSH_LOCALES, type PushLocale } from './render';

export const PUSH_LOCALE_SETTING_KEY = 'routing.pushLocale';

export class PushLocaleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PushLocaleError';
  }
}

/** Persisted push-body language; unreadable or removed values fall back to simplified Chinese. */
export function getPushLocale(handle: WebhookHubDbHandle): PushLocale {
  const value = readSetting(handle, PUSH_LOCALE_SETTING_KEY);
  return (PUSH_LOCALES as readonly string[]).includes(value as string)
    ? (value as PushLocale)
    : DEFAULT_PUSH_LOCALE;
}

export function setPushLocale(
  handle: WebhookHubDbHandle,
  locale: unknown,
  nowMs = Date.now(),
): PushLocale {
  if (!(PUSH_LOCALES as readonly unknown[]).includes(locale)) {
    throw new PushLocaleError(`Push locale must be one of ${PUSH_LOCALES.join(', ')}`);
  }
  writeSetting(handle, PUSH_LOCALE_SETTING_KEY, locale, nowMs);
  return locale as PushLocale;
}
