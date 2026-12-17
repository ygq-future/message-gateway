/** Browser-safe chat console defaults mirrored from the Chat Gateway config contract. */
export const PROVIDER_ACCOUNT_DEFAULTS = {
  proxyMode: 'inherit',
} as const;

export const RECORD_DEFAULTS = {
  enabled: true,
} as const;

export const PROVIDER_SELECTION = {
  providerType: 'qq_official',
  qqTargetType: 'c2c',
  telegramTargetType: 'chat',
} as const;

export const PAGINATION_DEFAULTS = {
  uiDeliveriesPageSize: 100,
} as const;

export const BINDING_DEFAULTS = {
  ttlMs: 120_000,
} as const;

export const UI_DEFAULTS = {
  bindingCountdownTickMs: 500,
  bindingInitialPollDelayMs: 300,
  bindingPollIntervalMs: 1_000,
} as const;

export const QUOTA_DEFAULTS = {
  qqDailyLimit: 1000,
  qqWarningThreshold: 800,
} as const;

export const HTTP_DEFAULTS = {
  timeoutMs: 15_000,
} as const;

export const TOKEN_DEFAULTS = {
  previewEdgeChars: 4,
  previewMaskThreshold: 12,
  mask: '••••••••',
} as const;
