/**
 * Browser-safe configuration defaults for chat-gateway.
 *
 * Single source of truth shared by the API schema, Drizzle column defaults, the delivery worker,
 * provider drivers, binding listeners and the console UI. Nothing here may import Node built-ins
 * or server modules, because the Vite console bundles this file.
 */

/** Outbound HTTP policy for provider calls and delivery attempts. */
export const HTTP_DEFAULTS = {
  timeoutMs: 15_000,
} as const;

export const HTTP_LIMITS = {
  minTimeoutMs: 1_000,
  maxTimeoutMs: 120_000,
} as const;

/** QQ Official Bot daily proactive-message quota policy. */
export const QUOTA_DEFAULTS = {
  qqDailyLimit: 1000,
  qqWarningThreshold: 800,
  /** Daily counters reset at midnight in UTC+8 (Tencent QQ Open Platform). */
  resetOffsetMinutes: 480,
} as const;

export const QUOTA_LIMITS = {
  minDailyLimit: 1,
  maxDailyLimit: 1_000_000,
} as const;

/** Provider selection defaults used by the console drawers and wizard. */
export const PROVIDER_SELECTION = {
  providerType: 'qq_official',
  qqTargetType: 'c2c',
  telegramTargetType: 'chat',
} as const;

/** Newly created provider accounts, channel aliases and bindings start enabled. */
export const RECORD_DEFAULTS = {
  enabled: true,
} as const;

/** Per-account outbound proxy policy, mirroring the mail collector contract. */
export const PROVIDER_ACCOUNT_DEFAULTS = {
  proxyMode: 'inherit',
} as const;

/** Accepted bounds for global and per-account proxy URLs. */
export const PROXY_DEFAULTS = {
  maxUrlLength: 2048,
} as const;

/** Provider driver endpoints, token lifetimes and message-shaping budgets. */
export const PROVIDER_DEFAULTS = {
  qqApiBaseUrl: 'https://api.bot.qq.com',
  qqSandboxApiBaseUrl: 'https://sandbox.api.sgroup.qq.com',
  qqTokenUrl: 'https://api.bot.qq.com/app/getAppAccessToken',
  qqTokenEarlyRefreshMs: 60_000,
  telegramApiBaseUrl: 'https://api.telegram.org',
  telegramMaxChunkLength: 3_800,
  telegramRawPreSplitLength: 3_200,
  /** Provider error text captured for diagnostics before truncation. */
  errorMessageMaxChars: 300,
} as const;

/** Delivery queue scheduling, retries and persisted error budget. */
export const DELIVERY_DEFAULTS = {
  maxAttempts: 5,
  pollIntervalMs: 1_000,
  batchSize: 20,
  backoffScheduleMs: [5_000, 30_000, 120_000, 600_000, 1_800_000],
  /** Persisted `delivery_jobs.last_error` character budget. */
  lastErrorMaxChars: 1_000,
} as const;

/** On-demand temporary binding sessions (QQ Gateway WebSocket / Telegram getUpdates). */
export const BINDING_DEFAULTS = {
  ttlMs: 120_000,
  minTtlMs: 15_000,
  maxTtlMs: 300_000,
  qqHandshakeTimeoutMs: 15_000,
  qqHeartbeatFallbackMs: 45_000,
  telegramPollTimeoutSec: 5,
  telegramPollIntervalMs: 250,
  /** How long finished session records stay queryable before pruning. */
  finishedSessionRetentionMs: 5 * 60 * 1000,
  /** Captured `BIND xxxxxx` codes are six digits. */
  codeMin: 100_000,
  codeMax: 1_000_000,
  /** Target/message preview length persisted in session snapshots. */
  contentPreviewChars: 48,
} as const;

/** Server-side list/redrive pagination bounds. */
export const PAGINATION_DEFAULTS = {
  deliveriesLimit: 50,
  deliveriesMaxLimit: 200,
  deliveriesMaxOffset: 100_000,
  redriveDefaultLimit: 100,
  redriveMaxLimit: 500,
  redriveMaxIds: 500,
  telegramUpdatesLimit: 20,
  /** Console deliveries table page size. */
  uiDeliveriesPageSize: 100,
} as const;

/** Admin payload field budgets shared by the request schemas. */
export const PAYLOAD_LIMITS = {
  /** Total alias slug length; the regex quantifier is `{0, max-1}` after the first char. */
  aliasSlugChars: 64,
  displayNameChars: 120,
  descriptionChars: 500,
  accountNameChars: 100,
  targetIdChars: 256,
  targetLabelChars: 120,
  testTitleChars: 200,
  testContentChars: 8_000,
} as const;

/** Internal API token preview masking. */
export const TOKEN_DEFAULTS = {
  previewEdgeChars: 4,
  previewMaskThreshold: 12,
  mask: '••••••••',
} as const;

/** Console polling cadence. */
export const UI_DEFAULTS = {
  bindingCountdownTickMs: 500,
  bindingInitialPollDelayMs: 300,
  bindingPollIntervalMs: 1_000,
} as const;

/** Sample payloads prefilled by the binding wizard and the test-push endpoint. */
export const TEST_PUSH_DEFAULTS = {
  title: 'Message Gateway 测试推送',
  content: '推送通道绑定完成，这是一条**连通性测试**消息。',
} as const;
