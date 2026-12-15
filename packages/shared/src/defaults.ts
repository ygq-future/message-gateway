/** Browser-safe defaults shared by the service listeners, launch scripts and consoles. */
export const DEFAULT_LISTEN_HOST = '127.0.0.1';
export const DEFAULT_PORTS = {
  mailCollector: 3100,
  webhookHubPublic: 3000,
  webhookHubAdmin: 3001,
  chatGateway: 3200,
} as const;

export const DEFAULT_FEDERATION_INVITE_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_FEDERATION_SYNC_INTERVAL_MS = 60 * 1000;
export const DEFAULT_FEDERATION_REQUEST_TIMEOUT_MS = 5_000;

export const MIN_ADMIN_PASSWORD_LENGTH = 8;
export const DEFAULT_SESSION_COOKIE_NAME = 'mg_session';
export const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
export const DEFAULT_HMAC_TOLERANCE_SECONDS = 300;

export const DEFAULT_SQLITE_BUSY_TIMEOUT_MS = 5000;
export const DEFAULT_MIGRATIONS_TABLE = '__drizzle_migrations';

export const DEFAULT_PUSH = { format: 'markdown', urgency: 'normal' } as const;
