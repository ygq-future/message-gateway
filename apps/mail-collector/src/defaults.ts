/** Local scheduling cadence, reconnect backoff and per-account IDLE connection budget. */
export const MAIL_POLLER_DEFAULTS = {
  tickIntervalMs: 5_000,
  maxReconnectDelayMs: 300_000,
  maxIdleFolders: 3,
  /** Maximum retained rows in `poll_logs`; older entries are pruned automatically. */
  maxPollLogs: 500,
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

/** Offset ceiling for console list pagination queries. */
export const MAIL_CONSOLE_QUERY_LIMITS = {
  maxOffset: 100_000,
} as const;

/** Global and per-account IMAP proxy defaults. */
export const MAIL_PROXY_DEFAULTS = {
  maxUrlLength: 2048,
} as const;

/** Truncation applied to error text persisted or shown to operators. */
export const MAIL_DIAGNOSTICS_LIMITS = {
  errorMessageMaxChars: 500,
  detailMaxChars: 300,
} as const;
