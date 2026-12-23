import { DEFAULT_WEBHOOK_MAX_BODY_BYTES } from '../defaults';

/**
 * Single source of truth for message, redaction, AI window, delivery, and audit bounds.
 *
 * Grouped in pipeline order: Ingress → Pre-Screen → Redaction → AI → Delivery → Audit.
 * Platform/model hard limits and internal OOM/ReDoS guardrails stay code constants here;
 * deployment-scale host limits (`MG_WEBHOOK_MAX_BODY_BYTES`, `MG_IMAP_MAX_MESSAGE_BYTES`)
 * expose bounded environment resolvers.
 */

export const INGRESS_LIMITS = {
  webhookMaxBodyBytesDefault: DEFAULT_WEBHOOK_MAX_BODY_BYTES,
  webhookMaxBodyBytesMin: 4 * 1024,
  webhookMaxBodyBytesMax: 32 * 1024 * 1024,
  imapMaxMessageBytesDefault: 10 * 1024 * 1024,
  imapMaxMessageBytesMin: 64 * 1024,
  imapMaxMessageBytesMax: 100 * 1024 * 1024,
  outboundMaxResponseBytes: 2 * 1024 * 1024,
} as const;

export const PRE_SCREEN_LIMITS = {
  trustedOtpMaxContentChars: 600,
} as const;

export const REDACTION_LIMITS = {
  maxScanTextLength: 250_000,
  maxMatchesPerRule: 500,
  guardWindowTokens: 512,
  guardWindowOverlapTokens: 128,
  guardTestMaxChars: 2_000,
  guardWasmThreadsMin: 1,
  guardWasmThreadsMax: 16,
  guardWasmThreadsDefaultCap: 4,
  metadataPackMaxChars: 1_000,
  urlCompactMinQueryChars: 48,
  urlCompactMinPathSegmentChars: 48,
  urlCompactMaxReadableSlugChars: 120,
} as const;

export const AI_INPUT_WINDOW = {
  headChars: 3_200,
  tailChars: 800,
  overlapChars: 200,
  maxChars: 3_200 + 800,
} as const;

export const AI_OUTPUT_LIMITS = {
  categoryMaxChars: 64,
  titleMaxChars: 200,
  summaryMaxChars: 4_000,
  reasonMaxChars: 2_000,
} as const;

export const DELIVERY_LIMITS = {
  messageContentMaxChars: 64 * 1024,
  telegramMaxChunkLength: 3_800,
  telegramRawPreSplitLength: 3_200,
  pushVisibleAttachmentsMax: 3,
} as const;

export const MAIL_ATTACHMENT_LIMITS = {
  maxSummaries: 50,
  maxFilenameChars: 200,
} as const;

export interface MailAttachmentSummary {
  filename: string;
  contentType: string;
  size: number | null;
}

export const AUDIT_LIMITS = {
  rawPayloadBodyCapBytes: 64 * 1024,
  textMaxChars: 64 * 1024,
  headerMaxEntries: 64,
  headerValueMaxChars: 512,
  maxRedactionHits: 2_000,
  metadataMaxStringChars: 4_000,
  metadataMaxItems: 100,
  metadataMaxDepth: 6,
  dryRunRawBodyMaxChars: 256 * 1024,
} as const;

/** Parses a non-negative integer limit from env, falling back on invalid values and clamping to `[min, max]`. */
export function parseBoundedIntEnv(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function resolveWebhookMaxBodyBytes(env: Record<string, string | undefined>): number {
  return parseBoundedIntEnv(
    env['MG_WEBHOOK_MAX_BODY_BYTES'],
    INGRESS_LIMITS.webhookMaxBodyBytesDefault,
    INGRESS_LIMITS.webhookMaxBodyBytesMin,
    INGRESS_LIMITS.webhookMaxBodyBytesMax,
  );
}

export function resolveImapMaxMessageBytes(env: Record<string, string | undefined>): number {
  return parseBoundedIntEnv(
    env['MG_IMAP_MAX_MESSAGE_BYTES'],
    INGRESS_LIMITS.imapMaxMessageBytesDefault,
    INGRESS_LIMITS.imapMaxMessageBytesMin,
    INGRESS_LIMITS.imapMaxMessageBytesMax,
  );
}

/**
 * Resolves the ONNX Runtime WASM thread budget from `MG_GUARD_WASM_THREADS`, defaulting to
 * half the host's logical cores capped at 4 (leaving headroom for HTTP/IMAP/SQLite).
 */
export function resolveGuardWasmThreads(
  env: Record<string, string | undefined>,
  cpuCount: number,
): number {
  const safeCpus = Number.isFinite(cpuCount) && cpuCount > 0 ? Math.floor(cpuCount) : 1;
  const fallback = Math.min(
    REDACTION_LIMITS.guardWasmThreadsDefaultCap,
    Math.max(REDACTION_LIMITS.guardWasmThreadsMin, Math.floor(safeCpus / 2)),
  );
  return parseBoundedIntEnv(
    env['MG_GUARD_WASM_THREADS'],
    fallback,
    REDACTION_LIMITS.guardWasmThreadsMin,
    REDACTION_LIMITS.guardWasmThreadsMax,
  );
}
