import {
  AI_DEFAULTS,
  AI_LIMITS,
  isAiResponseLanguagePreset,
  type AiResponseLanguagePreset,
} from '@mg/webhook-hub/ai-config';
import type { ProxyMode } from '@mg/shared';
import type { TranslationKey } from '@mg/ui';
import type { AiProviderAdmin, AiProviderInput } from '../../api';
import { isValidProviderProxyUrl } from '../../api/chat';

/** `custom` is a UI-only sentinel; the stored value is the operator's own instruction text. */
export type LanguageChoice = AiResponseLanguagePreset | 'custom';

export const LANGUAGE_LABEL_KEYS = {
  'zh-CN': 'hub.ai.language.zh-CN',
  'zh-TW': 'hub.ai.language.zh-TW',
  en: 'hub.ai.language.en',
  ja: 'hub.ai.language.ja',
  ko: 'hub.ai.language.ko',
  original: 'hub.ai.language.original',
} as const satisfies Record<AiResponseLanguagePreset, TranslationKey>;

export interface ProviderDraft {
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  responseLanguageChoice: LanguageChoice;
  responseLanguageCustom: string;
  timeoutSeconds: string;
  priority: string;
  enabled: boolean;
  proxyMode: ProxyMode;
  proxyUrl: string;
}

/** Splits a stored language into the select choice plus the custom text it stands for. */
export function languageChoice(value: string): {
  responseLanguageChoice: LanguageChoice;
  responseLanguageCustom: string;
} {
  return isAiResponseLanguagePreset(value)
    ? { responseLanguageChoice: value, responseLanguageCustom: '' }
    : { responseLanguageChoice: 'custom', responseLanguageCustom: value };
}

export function toProviderDraft(provider: AiProviderAdmin | null): ProviderDraft {
  const language = languageChoice(provider?.responseLanguage ?? AI_DEFAULTS.responseLanguage);
  return {
    name: provider?.name ?? '',
    baseUrl: provider?.baseUrl ?? AI_DEFAULTS.baseUrl,
    model: provider?.model ?? '',
    apiKey: '',
    ...language,
    timeoutSeconds: String((provider?.timeoutMs ?? AI_DEFAULTS.timeoutMs) / 1000),
    priority: String(provider?.priority ?? AI_DEFAULTS.priority),
    enabled: provider?.enabled ?? AI_DEFAULTS.enabled,
    proxyMode:
      provider?.proxyMode === 'direct' || provider?.proxyMode === 'custom'
        ? provider.proxyMode
        : 'inherit',
    proxyUrl: provider?.proxyUrl ?? '',
  };
}

/** Only placeholder-free dictionary keys, so the typed translator accepts a single argument. */
export type ProviderValidationErrorKey =
  | 'hub.ai.error.nameRequired'
  | 'hub.ai.error.baseUrlInvalid'
  | 'hub.ai.error.modelRequired'
  | 'hub.ai.error.apiKeyRequired'
  | 'hub.ai.error.languageRequired'
  | 'hub.ai.error.number'
  | 'hub.ai.error.timeoutRange'
  | 'gateway.providers.proxyUrlInvalid';

export type ProviderDraftField =
  'name' | 'baseUrl' | 'model' | 'apiKey' | 'language' | 'timeout' | 'priority' | 'proxy';

export interface ProviderDraftValidation {
  field: ProviderDraftField;
  errorKey: ProviderValidationErrorKey;
}

/** Field-ordered validation mirroring the API schema; returns the first problem only. */
export function validateProviderDraft(
  draft: ProviderDraft,
  options: { isNew: boolean },
): ProviderDraftValidation | undefined {
  if (!draft.name.trim()) return { field: 'name', errorKey: 'hub.ai.error.nameRequired' };
  if (!/^https?:\/\/\S+$/i.test(draft.baseUrl.trim())) {
    return { field: 'baseUrl', errorKey: 'hub.ai.error.baseUrlInvalid' };
  }
  if (!draft.model.trim()) return { field: 'model', errorKey: 'hub.ai.error.modelRequired' };
  if (options.isNew && !draft.apiKey.trim()) {
    return { field: 'apiKey', errorKey: 'hub.ai.error.apiKeyRequired' };
  }
  if (draft.responseLanguageChoice === 'custom' && !draft.responseLanguageCustom.trim()) {
    return { field: 'language', errorKey: 'hub.ai.error.languageRequired' };
  }
  const seconds = Number(draft.timeoutSeconds);
  const priority = Number(draft.priority);
  if (
    !/^\d+(?:\.\d{1,3})?$/.test(draft.timeoutSeconds) ||
    seconds < AI_LIMITS.minTimeoutMs / 1000 ||
    seconds > AI_LIMITS.maxTimeoutMs / 1000
  ) {
    return { field: 'timeout', errorKey: 'hub.ai.error.timeoutRange' };
  }
  if (!Number.isInteger(priority)) {
    return { field: 'priority', errorKey: 'hub.ai.error.number' };
  }
  if (draft.proxyMode === 'custom' && !isValidProviderProxyUrl(draft.proxyUrl)) {
    return { field: 'proxy', errorKey: 'gateway.providers.proxyUrlInvalid' };
  }
  return undefined;
}

/** Model discovery needs an endpoint plus either a freshly typed key or the stored key. */
export function canFetchProviderModels(
  draft: Pick<ProviderDraft, 'baseUrl' | 'apiKey'>,
  provider: Pick<AiProviderAdmin, 'hasApiKey'> | null,
): boolean {
  if (!draft.baseUrl.trim()) return false;
  return draft.apiKey.trim().length > 0 || (provider?.hasApiKey ?? false);
}

export function toProviderPayload(draft: ProviderDraft): AiProviderInput {
  return {
    name: draft.name.trim(),
    baseUrl: draft.baseUrl.trim(),
    model: draft.model.trim(),
    responseLanguage:
      draft.responseLanguageChoice === 'custom'
        ? draft.responseLanguageCustom.trim()
        : draft.responseLanguageChoice,
    timeoutMs: Math.round(Number(draft.timeoutSeconds) * 1000),
    priority: Number(draft.priority),
    enabled: draft.enabled,
    proxyMode: draft.proxyMode,
    proxyUrl: draft.proxyMode === 'custom' ? draft.proxyUrl.trim() : null,
    ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
  };
}
