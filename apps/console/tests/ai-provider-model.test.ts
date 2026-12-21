import { AI_DEFAULTS } from '@mg/webhook-hub/ai-config';
import { describe, expect, it } from 'bun:test';
import {
  canFetchProviderModels,
  languageChoice,
  toProviderDraft,
  toProviderPayload,
  validateProviderDraft,
} from '../src/features/ai/ai-provider-model';
import type { AiProviderAdmin } from '../src/api';

const PROVIDER: AiProviderAdmin = {
  id: 'provider-1',
  name: 'DeepSeek primary',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  responseLanguage: 'zh-CN',
  timeoutMs: AI_DEFAULTS.timeoutMs,
  priority: 10,
  enabled: true,
  proxyMode: 'inherit',
  proxyUrl: null,
  hasApiKey: true,
  configVersion: 1,
  testState: 'passed',
  qualified: true,
  lastTestStatus: 'ok',
  lastTestAt: '2026-12-11T00:00:00.000Z',
  lastTestError: null,
  lastTestConfigVersion: 1,
  lastTestLatencyMs: 120,
  stats: {
    analysisCount: 0,
    successCount: 0,
    failureCount: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    updatedAt: null,
  },
  createdAt: '2026-12-11T00:00:00.000Z',
  updatedAt: '2026-12-11T00:00:00.000Z',
};

describe('AI provider draft model', () => {
  it('defaults a new node to Simplified Chinese and one minute', () => {
    const draft = toProviderDraft(null);
    expect(draft.responseLanguageChoice).toBe('zh-CN');
    expect(draft.timeoutSeconds).toBe('60');
    expect(toProviderPayload(draft).timeoutMs).toBe(60_000);
  });

  it('maps preset languages to the select and custom text to the textarea', () => {
    expect(languageChoice('ja')).toEqual({
      responseLanguageChoice: 'ja',
      responseLanguageCustom: '',
    });
    expect(languageChoice('使用繁体中文')).toEqual({
      responseLanguageChoice: 'custom',
      responseLanguageCustom: '使用繁体中文',
    });
  });

  it('round-trips a custom language through the API payload verbatim', () => {
    const draft = toProviderDraft({
      ...PROVIDER,
      responseLanguage: 'Use French, keep product names.',
      timeoutMs: 120_000,
    });
    expect(draft.responseLanguageChoice).toBe('custom');
    const payload = toProviderPayload(draft);
    expect(payload.responseLanguage).toBe('Use French, keep product names.');
    expect(payload.timeoutMs).toBe(120_000);
  });

  it('validates language and seconds before converting to milliseconds', () => {
    const base = toProviderDraft(PROVIDER);
    expect(
      validateProviderDraft({ ...base, responseLanguageChoice: 'custom' }, { isNew: false }),
    ).toEqual({ field: 'language', errorKey: 'hub.ai.error.languageRequired' });
    expect(validateProviderDraft({ ...base, timeoutSeconds: '0.999' }, { isNew: false })).toEqual({
      field: 'timeout',
      errorKey: 'hub.ai.error.timeoutRange',
    });
    expect(
      validateProviderDraft({ ...base, timeoutSeconds: '900' }, { isNew: false }),
    ).toBeUndefined();
    expect(
      validateProviderDraft({ ...base, timeoutSeconds: '900.001' }, { isNew: false })?.field,
    ).toBe('timeout');
    expect(toProviderPayload({ ...base, timeoutSeconds: '42.125' }).timeoutMs).toBe(42125);
  });

  it('requires an API key only for new nodes and reports the first invalid field', () => {
    const base = { ...toProviderDraft(PROVIDER), apiKey: '' };
    expect(validateProviderDraft(base, { isNew: true })).toEqual({
      field: 'apiKey',
      errorKey: 'hub.ai.error.apiKeyRequired',
    });
    expect(validateProviderDraft(base, { isNew: false })).toBeUndefined();
    expect(validateProviderDraft({ ...base, name: '  ' }, { isNew: false })).toEqual({
      field: 'name',
      errorKey: 'hub.ai.error.nameRequired',
    });
  });

  it('gates model discovery on endpoint and key while honoring a stored key when editing', () => {
    expect(canFetchProviderModels({ baseUrl: '', apiKey: 'key' }, null)).toBe(false);
    expect(canFetchProviderModels({ baseUrl: '  ', apiKey: 'key' }, null)).toBe(false);
    expect(canFetchProviderModels({ baseUrl: 'https://ai.test/v1', apiKey: '  ' }, null)).toBe(
      false,
    );
    expect(canFetchProviderModels({ baseUrl: 'https://ai.test/v1', apiKey: 'key' }, null)).toBe(
      true,
    );
    // Editing may leave the key blank and rely on the stored provider secret.
    expect(
      canFetchProviderModels({ baseUrl: 'https://ai.test/v1', apiKey: '' }, { hasApiKey: true }),
    ).toBe(true);
    expect(canFetchProviderModels({ baseUrl: '', apiKey: '' }, { hasApiKey: true })).toBe(false);
    expect(
      canFetchProviderModels({ baseUrl: 'https://ai.test/v1', apiKey: '' }, { hasApiKey: false }),
    ).toBe(false);
  });
});
