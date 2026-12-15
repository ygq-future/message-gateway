export const AI_RESPONSE_LANGUAGE_PRESETS = [
  'zh-CN',
  'zh-TW',
  'en',
  'ja',
  'ko',
  'original',
] as const;
export type AiResponseLanguagePreset = (typeof AI_RESPONSE_LANGUAGE_PRESETS)[number];

export const AI_DEFAULTS = {
  masterEnabled: false,
  baseUrl: 'https://api.openai.com/v1',
  responseLanguage: 'zh-CN' satisfies AiResponseLanguagePreset,
  timeoutMs: 60_000,
  probeTimeoutMs: 15_000,
  priority: 100,
  enabled: true,
  temperature: 0.1,
} as const;

export const AI_LIMITS = {
  languageChars: 200,
  minTimeoutMs: 1000,
  maxTimeoutMs: 900_000,
  minPriority: 0,
  maxPriority: 1000,
} as const;

export function isAiResponseLanguagePreset(value: string): value is AiResponseLanguagePreset {
  return (AI_RESPONSE_LANGUAGE_PRESETS as readonly string[]).includes(value);
}
