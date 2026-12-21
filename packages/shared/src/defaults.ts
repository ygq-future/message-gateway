/** Browser-safe defaults shared by the service listeners, launch scripts and consoles. */
export const DEFAULT_LISTEN_HOST = '127.0.0.1';
export const DEFAULT_PORTS = {
  webhookHubPublic: 3000,
  webhookHubAdmin: 3001,
} as const;

export const MIN_ADMIN_PASSWORD_LENGTH = 8;
export const MAX_ADMIN_PASSWORD_LENGTH = 128;
export const DEFAULT_SESSION_COOKIE_NAME = 'mg_session';
export const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
export const DEFAULT_MFA_PENDING_TTL_SECONDS = 60 * 5;
export const DEFAULT_TRUSTED_DEVICE_TTL_SECONDS = 60 * 60 * 24 * 30;
export const DEFAULT_HMAC_TOLERANCE_SECONDS = 300;
export const DEFAULT_WEBHOOK_MAX_BODY_BYTES = 1024 * 1024;

export const DEFAULT_SQLITE_BUSY_TIMEOUT_MS = 5000;
export const DEFAULT_MIGRATIONS_TABLE = '__drizzle_migrations';

export const DEFAULT_PUSH = { format: 'markdown', urgency: 'normal' } as const;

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
/** Admin console list pagination and overview window. */
export const MAIL_CONSOLE_DEFAULTS = {
  monitoringRefreshMs: 5_000,
  pollLogLimit: 50,
  pollLogLimitMax: 200,
  outboxLimit: 50,
  outboxLimitMax: 200,
  overviewWindowMs: 24 * 60 * 60 * 1000,
} as const;
