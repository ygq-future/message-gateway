import { DEFAULT_LISTEN_HOST, DEFAULT_PORTS } from '@mg/shared/defaults';

/**
 * Single source of truth for mail-collector configuration defaults, grouped by domain and shared
 * by the HTTP schemas, IMAP transport/poller, outbox worker, Drizzle column defaults and the admin
 * console. Keep this module browser-safe (no `node:` imports) so the SPA can import it.
 */

/** Mailbox account columns, the create-account schema and the new-account form. */
export const MAIL_ACCOUNT_DEFAULTS = {
  providerPreset: 'custom',
  authType: 'password',
  imapPort: 993,
  imapSecure: true,
  folders: ['INBOX'],
  pollIntervalSeconds: 300,
  firstSyncPolicy: 'future_only',
  latestN: 10,
  bodyMaxChars: 8000,
  enabled: true,
  proxyMode: 'inherit',
} as const;

/** Accepted ranges for account fields; enforced by the API schemas and the drawer validation. */
export const MAIL_ACCOUNT_LIMITS = {
  nameMaxLength: 100,
  emailAddressMaxLength: 320,
  imapHostMaxLength: 255,
  imapPortMin: 1,
  imapPortMax: 65_535,
  usernameMaxLength: 320,
  passwordMaxLength: 500,
  folderPathMaxLength: 255,
  folderMaxCount: 50,
  pollIntervalSecondsMin: 60,
  pollIntervalSecondsMax: 86_400,
  latestNMin: 1,
  latestNMax: 100,
  bodyMaxCharsMin: 500,
  bodyMaxCharsMax: 200_000,
} as const;

/** Local scheduling cadence, reconnect backoff and per-account IDLE connection budget. */
export const MAIL_POLLER_DEFAULTS = {
  tickIntervalMs: 5_000,
  maxReconnectDelayMs: 300_000,
  maxIdleFolders: 3,
} as const;

/** IMAP transport timeouts applied by the `imapflow` connection factory. */
export const MAIL_IMAP_DEFAULTS = {
  connectionTimeoutMs: 15_000,
  socketTimeoutMs: 60_000,
  maxIdleTimeMs: 25 * 60_000,
} as const;

/** Outbox drain cadence, batching and retry pacing. */
export const MAIL_OUTBOX_DEFAULTS = {
  pollIntervalMs: 1_000,
  batchSize: 20,
  requestTimeoutMs: 10_000,
  backoffScheduleMs: [5_000, 15_000, 60_000, 300_000, 900_000],
  /** Delay used when the backoff schedule is exhausted or empty. */
  retryFallbackDelayMs: 5_000,
  /** Automatic delivery attempts before a row is parked as `failed` for an operator retry. */
  maxAttemptCount: 10,
  retryBatchLimit: 100,
} as const;

/** Batch/selection ceilings for operator replay and purge actions. */
export const MAIL_OUTBOX_LIMITS = {
  retryBatchLimitMax: 500,
  idFilterMaxCount: 500,
} as const;

/** Hub pairing defaults; the admin listener is the default delivery target. */
export const MAIL_SETTINGS_DEFAULTS = {
  hubBaseUrl: `http://${DEFAULT_LISTEN_HOST}:${DEFAULT_PORTS.webhookHubAdmin}`,
  connectivityTestTimeoutMs: 5_000,
} as const;

/** Accepted lengths for the persisted Hub settings. */
export const MAIL_SETTINGS_LIMITS = {
  hubBaseUrlMaxLength: 500,
  internalTokenMaxLength: 500,
} as const;

/** Global and per-account IMAP proxy defaults. */
export const MAIL_PROXY_DEFAULTS = {
  maxUrlLength: 2048,
} as const;

/** Admin console list pagination and overview window. */
export const MAIL_CONSOLE_DEFAULTS = {
  monitoringRefreshMs: 5_000,
  pollLogLimit: 50,
  pollLogLimitMax: 200,
  outboxLimit: 50,
  outboxLimitMax: 200,
  /** Rows requested per page by the Logs view. */
  listPageSize: 100,
  overviewWindowMs: 24 * 60 * 60 * 1000,
} as const;

/** Truncation applied to error text persisted or shown to operators. */
export const MAIL_DIAGNOSTICS_LIMITS = {
  errorMessageMaxChars: 500,
  detailMaxChars: 300,
} as const;
