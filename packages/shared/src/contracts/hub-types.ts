import { z } from 'zod';

export const sourceTypeSchema = z.enum(['email', 'sms', 'webhook', 'custom']);
export type SourceType = z.infer<typeof sourceTypeSchema>;

export const pushFormatSchema = z.enum(['markdown', 'text']);
export type PushFormat = z.infer<typeof pushFormatSchema>;

export const pushUrgencySchema = z.enum(['low', 'normal', 'high', 'critical']);
export type PushUrgency = z.infer<typeof pushUrgencySchema>;

export const PLACEHOLDER_TYPES = [
  'OTP',
  'SECRET',
  'ID_CARD',
  'BANK_CARD',
  'PHONE',
  'EMAIL',
  'NAME',
  'ADDRESS',
  'ACCOUNT',
  'DATE',
  'IP',
  'URL',
  'CUSTOM',
] as const;
export type PlaceholderType = (typeof PLACEHOLDER_TYPES)[number];

export interface RedactionSpanReport {
  start: number;
  end: number;
  type: PlaceholderType;
  placeholder: string;
  ruleId: string;
  ruleKey: string;
}

export const GUARD_ENTITY_TYPES = [
  'NAME',
  'ADDRESS',
  'ACCOUNT',
  'SECRET',
  'PHONE',
  'EMAIL',
  'DATE',
  'BANK_CARD',
  'IP',
  'URL',
] as const;
export type GuardEntityType = (typeof GUARD_ENTITY_TYPES)[number];

export const MESSAGE_OUTCOMES = [
  'collected_only',
  'ignored',
  'dispatched',
  'delivered',
  'partial_delivered',
  'retrying',
  'failed',
  'result_unavailable',
] as const;
export type MessageOutcome = (typeof MESSAGE_OUTCOMES)[number];

export interface MessageDeliveryOutcomeSummary {
  outcome: MessageOutcome;
  reason?: string;
  deliveredCount: number;
  failedCount: number;
  retryingCount: number;
  pendingCount: number;
  totalTargets: number;
}

export const AI_REQUEST_FAILURES = [
  'timeout',
  'http_error',
  'request_error',
  'parse_error',
] as const;

/** `analysis` is a pipeline call, `probe` an operator-initiated connectivity test. */
export const AI_FAILURE_KINDS = ['analysis', 'probe'] as const;
export type AiFailureKind = (typeof AI_FAILURE_KINDS)[number];

/**
 * Closed failure vocabulary shared by the pipeline, the probe and the UI. A successful exchange is
 * never stored, so `ok` is deliberately absent.
 */
export const AI_FAILURE_STATUSES = [...AI_REQUEST_FAILURES, 'corrupted_placeholder'] as const;
export type AiFailureStatus = (typeof AI_FAILURE_STATUSES)[number];

/** Public projection: metadata only, never the sealed prompt or provider body. */
export interface AiFailureListItem {
  id: string;
  providerId: string | null;
  providerName: string;
  model: string;
  kind: AiFailureKind;
  status: AiFailureStatus;
  eventId: string | null;
  sourceKey: string | null;
  httpStatus: number | null;
  latencyMs: number;
  error: string;
  /** True when a provider body was captured and sealed; derived without reading the blob. */
  hasResponse: boolean;
  createdAt: number;
  expiresAt: number;
}

/** Decrypted diagnostic payload; operator-only material behind the authenticated admin API. */
export interface AiFailureDetail extends AiFailureListItem {
  /** Complete system prompt exactly as it was sent, including every policy clause. */
  systemPrompt: string;
  /** Placeholder-safe user message exactly as it was sent. */
  userMessage: string;
  /** Raw provider body (non-2xx included); null when no reply was received. */
  rawResponse: string | null;
}

export interface AiFailureFilter {
  /** Free-text search across provider name, model, event id, source key and error text. */
  query?: string;
  providerId?: string;
  kind?: AiFailureKind;
  status?: AiFailureStatus;
  eventId?: string;
  /** Epoch milliseconds lower bound (inclusive). */
  from?: number;
  /** Epoch milliseconds upper bound (inclusive). */
  to?: number;
  offset?: number;
  limit?: number;
}
