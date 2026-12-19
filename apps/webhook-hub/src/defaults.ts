import {
  DEFAULT_HMAC_TOLERANCE_SECONDS,
  DEFAULT_LISTEN_HOST,
  DEFAULT_PORTS,
} from '@mg/shared/defaults';
import type { MailDedupSettings } from '@mg/shared/contracts';
import type { GuardSettings } from './guard';

/**
 * Browser-safe configuration defaults for the Webhook Hub.
 *
 * Every operator-visible default lives here so the admin console, the API schemas, the runtime and
 * the Drizzle column fallbacks agree on one value. Listener ports and the listen host come from
 * `@mg/shared`; nothing in this module imports a server-only file, so the Web UI can use it too.
 */

/* ------------------------------------------------------------------ network */

export const LOOPBACK_BIND_HOST = DEFAULT_LISTEN_HOST;
export const ALL_IPV4_BIND_HOST = '0.0.0.0';

/** Persisted ingress listener state before the operator picks a mode. */
export const NETWORK_DEFAULTS = {
  mode: 'loopback',
  port: DEFAULT_PORTS.webhookHubPublic,
  interfaceName: null,
  address: null,
  customBindHost: null,
  externalBaseUrl: null,
} as const;

/* --------------------------------------------------------------- pagination */

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
export const MAX_PAGE_OFFSET = 1_000_000;
export const DEFAULT_OVERVIEW_HOURS = 24;
export const MAX_OVERVIEW_HOURS = 720;

/* ---------------------------------------------------------------- settings */

export const AUDIT_FILTER_STATUSES = [
  'ignored_topic',
  'ai_should_notify_false',
  'ai_urgency_filtered',
  'ai_category_filtered',
  'ai_condition_filtered',
] as const;
export type AuditFilterStatus = (typeof AUDIT_FILTER_STATUSES)[number];

export const AUDIT_STATUSES = [
  'dispatched',
  'suppressed',
  'dropped',
  'dispatch_failed',
  'unrouted',
  'deduplicated',
  ...AUDIT_FILTER_STATUSES,
] as const;
export type AuditStatus = (typeof AUDIT_STATUSES)[number];

export const DEFAULT_AUDIT_RETENTION_DAYS = 30;
export const AUDIT_RETENTION_OPTIONS = [7, 30, 90] as const;
export const DEFAULT_INTERNAL_MAIL_RETENTION_DAYS = 7;
export const INTERNAL_MAIL_RETENTION_DAYS_MAX = 30;

/* ------------------------------------------------------------------- audit */

export const RAW_PAYLOAD_BODY_CAP_BYTES = 64 * 1024;
export const AUDIT_TEXT_MAX_CHARS = 64 * 1024;
export const AUDIT_HEADER_MAX_ENTRIES = 64;
export const AUDIT_HEADER_VALUE_MAX_CHARS = 512;
export const AUDIT_MAX_REDACTION_HITS = 2_000;
export const AUDIT_METADATA_MAX_STRING_CHARS = 4_000;
export const AUDIT_METADATA_MAX_ITEMS = 100;
export const AUDIT_METADATA_MAX_DEPTH = 6;
/** Bounds on untrusted display text surfaced in audit lists. */
export const AUDIT_PREVIEW_LIMITS = {
  subjectChars: 160,
  senderNameChars: 80,
  senderAddressChars: 120,
  recipientNameChars: 80,
  recipientAddressChars: 120,
  sourceMailboxChars: 80,
  sourceMailboxAddressChars: 120,
  sourceFolderChars: 80,
} as const;
export const DEFAULT_RETENTION_INTERVAL_MS = 60 * 60 * 1000;

/* --------------------------------------------------------------- redaction */

export const DEFAULT_REDACTION_MAPPING_RETENTION_DAYS = 7;
/** 0 keeps nothing on disk; every other value is a purge window in days. */
export const REDACTION_MAPPING_RETENTION_OPTIONS = [0, 1, 3, 7, 14, 30] as const;

/* ------------------------------------------------------- AI failure history */

/**
 * Failed AI exchanges are kept for diagnosis only; successes are never written. Retention 0 turns
 * the history off entirely, and every stored prompt/response is sealed with the hub master key.
 */
export const DEFAULT_AI_FAILURE_RETENTION_DAYS = 7;
export const AI_FAILURE_RETENTION_OPTIONS = [0, 1, 3, 7, 14, 30] as const;

export const REDACTION_RULE_DEFAULTS = {
  description: '',
  placeholderType: 'CUSTOM',
  flags: 'g',
  validator: 'none',
  captureGroup: 0,
  enabled: true,
  /** Creation order for operator rules; built-in rules are spaced by ten. */
  sortOrder: 1_000,
  /** Legacy column fallback for rows inserted outside the API. */
  storedSortOrder: 0,
} as const;

export const defaultGuardSettings = {
  enabled: false,
  threshold: 0.8,
  idleMs: 300_000,
} as const satisfies GuardSettings;

export const GUARD_TEST_LIMIT = 2_000;
/** A failed model load or inference is not retried for this long, keeping CPU off the hot path. */
export const GUARD_RETRY_COOLDOWN_MS = 30_000;

/** Console polling cadence: fast while the model loads, slow heartbeat once it is ready. */
export const GUARD_FAST_POLL_MS = 1_500;
export const GUARD_IDLE_POLL_MS = 5_000;

/* ----------------------------------------------------------------- routing */

export const DEFAULT_MESSAGE_TEMPLATE = '{{event.title}}\n\n{{event.content}}';

export const FILTER_URGENCIES = ['normal', 'high', 'critical'] as const;

export const ROUTING_RULE_DEFAULTS = {
  enabled: true,
  priority: 100,
  /** Reordering rewrites priorities in steps so single rules stay insertable. */
  priorityStep: 10,
  stopOnMatch: true,
  mode: 'direct',
  /** Inherit the persisted global push-body language unless the rule overrides it. */
  pushLocale: 'inherit',
  aiPolicy: 'inherit',
  /** A `direct` rule never consumes AI output. */
  directAiPolicy: 'skip_fast_path',
  /** Fresh rules forward the original message when AI is unavailable; pause/drop are opt-in. */
  aiFailureFallback: 'forward_original',
  contentPreset: 'smart',
  directContentPreset: 'original',
  /** Legacy column fallback; every rule written through the API carries an explicit preset. */
  storedContentPreset: 'custom',
  messageTemplate: DEFAULT_MESSAGE_TEMPLATE,
} as const;

/** Locally rendered push-body language. */
export const PUSH_LOCALES = ['zh-CN', 'en-US'] as const;
export type PushLocale = (typeof PUSH_LOCALES)[number];
export const DEFAULT_PUSH_LOCALE: PushLocale = 'zh-CN';

/** Per-rule push-body language: `inherit` follows the persisted global language. */
export const ROUTING_RULE_PUSH_LOCALES = ['inherit', ...PUSH_LOCALES] as const;
export type RoutingRulePushLocale = (typeof ROUTING_RULE_PUSH_LOCALES)[number];

/* ----------------------------------------------------------------- sources */

export const SOURCE_DEFAULTS = {
  enabled: true,
  sourceType: 'webhook',
  mode: 'pipeline',
  adapterType: 'android_income_sms_gateway_webhook',
  mappingContentPath: 'content',
  trustedInternal: false,
  dedupWindowSeconds: 300,
  retainRawPayload: false,
  rawRetentionDays: 7,
} as const;

export const DEFAULT_SOURCE_RATE_LIMIT = { limit: 120, windowSeconds: 60 } as const;

export const SOURCE_AUTH_DEFAULTS = {
  type: 'none',
  headerName: 'x-webhook-token',
  queryParam: 'token',
  algorithm: 'sha256',
  encoding: 'hex',
  payloadMode: 'raw-body',
  signatureHeader: 'x-signature',
  timestampHeader: 'x-timestamp',
  timestampToleranceSeconds: DEFAULT_HMAC_TOLERANCE_SECONDS,
  timestampUnit: 'auto',
  timestampOrder: 'body-first',
  timestampSeparator: '.',
} as const;

export const SOURCE_REPLY_DEFAULTS = {
  status: 200,
  headers: {},
  body: { ok: true },
  bodyType: 'json',
} as const;

/* -------------------------------------------------------------- mail dedup */

export const MAIL_DEDUP_DEFAULTS: MailDedupSettings = {
  enabled: true,
  mode: 'normalized',
  windowMinutes: 30,
  scope: 'all',
  groups: [],
  stripForwardHeaders: true,
  logDuplicates: true,
};

/* -------------------------------------------------------------- mail queue */

export const DEFAULT_MAIL_QUEUE_POLL_INTERVAL_MS = 500;
export const DEFAULT_MAIL_QUEUE_BATCH_SIZE = 5;
export const DEFAULT_MAIL_CALLBACK_BATCH_SIZE = 10;
export const DEFAULT_MAIL_CALLBACK_TIMEOUT_MS = 8_000;

/** Bounded retry for the Hub's own processing; the transport already returned `202`. */
export const MAIL_JOB_BACKOFF_MS = [2_000, 10_000, 60_000, 300_000] as const;
export const MAIL_JOB_MAX_ATTEMPTS = 5;
/** Callback delivery is retried far longer than processing: Mail may simply be restarting. */
export const MAIL_CALLBACK_BACKOFF_MS = [2_000, 10_000, 30_000, 120_000, 300_000] as const;
export const MAIL_CALLBACK_MAX_ATTEMPTS = 6;

/** Replayed header values are bounded; credentials are never in the allowlist at all. */
export const MAIL_JOB_HEADER_MAX_VALUE_CHARS = 512;
/** Route failure reasons are operator-facing text; they are clipped before reaching Mail. */
export const MAIL_ROUTE_REASON_MAX_CHARS = 300;

/* ----------------------------------------------------------------- dry run */

export const DEFAULT_DRY_RUN_AI_MODE = 'mock';
export const DRY_RUN_RAW_BODY_MAX_CHARS = 256 * 1024;
