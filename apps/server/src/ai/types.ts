import { normalizeAiCategory, type AiPolicy } from '@mg/shared/contracts';
import { DEFAULT_PUSH } from '@mg/shared/defaults';
import {
  AI_DEFAULTS,
  AI_LIMITS,
  AI_OUTPUT_LIMITS,
  isAiResponseLanguagePreset,
  type AiResponseLanguagePreset,
} from '@mg/shared/contracts';
import { z } from 'zod';
import type { AiSafeEvent } from '../redaction/ai-safe-event';

export const AI_URGENCIES = ['low', 'normal', 'high', 'critical'] as const;
export type AiUrgency = (typeof AI_URGENCIES)[number];

const LANGUAGE_INSTRUCTIONS: Record<AiResponseLanguagePreset, string> = {
  'zh-CN': 'Write every natural-language field in Simplified Chinese (简体中文).',
  'zh-TW': 'Write every natural-language field in Traditional Chinese (繁體中文).',
  en: 'Write every natural-language field in English.',
  ja: 'Write every natural-language field in Japanese (日本語).',
  ko: 'Write every natural-language field in Korean (한국어).',
  original: 'Write every natural-language field in the same language as the source message.',
};

/** Prompt clause for a stored response-language preference (preset or custom guidance). */
export function buildResponseLanguageInstruction(responseLanguage: string): string {
  const trimmed = responseLanguage.trim();
  if (trimmed.length === 0) return LANGUAGE_INSTRUCTIONS[AI_DEFAULTS.responseLanguage];
  if (isAiResponseLanguagePreset(trimmed)) return LANGUAGE_INSTRUCTIONS[trimmed];
  return `Write every natural-language field following this operator instruction: ${trimmed.slice(
    0,
    AI_LIMITS.languageChars,
  )}`;
}

function normalizeBooleanish(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', 'yes', '1', 'on', 'notify'].includes(normalized)) return true;
    if (['false', 'no', '0', 'off', 'ignore', 'skip'].includes(normalized)) return false;
  }
  return true;
}

function normalizeUrgency(value: unknown): AiUrgency {
  if (typeof value !== 'string') return 'normal';
  const normalized = value.trim().toLowerCase();
  return (AI_URGENCIES as readonly string[]).includes(normalized)
    ? (normalized as AiUrgency)
    : 'normal';
}

const booleanishSchema = z.preprocess(normalizeBooleanish, z.boolean());
const urgencySchema = z.preprocess(normalizeUrgency, z.enum(AI_URGENCIES));

function toTrimmedList(value: unknown, maxItems: number): unknown {
  if (typeof value === 'string') {
    return value
      .split(/[,\n]/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .slice(0, maxItems);
  }
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .slice(0, maxItems);
  }
  return value;
}

function listSchema(maxItems: number, maxLength: number) {
  return z.preprocess(
    (value) => toTrimmedList(value, maxItems),
    z.array(z.string().trim().min(1).max(maxLength)).max(maxItems),
  );
}

const tagsSchema = listSchema(20, 64);
const keyPointsSchema = listSchema(8, 200);
const actionsSchema = listSchema(8, 200);

export const aiPatchSchema = z.object({
  shouldNotify: booleanishSchema.catch(true).default(true),
  ignoredTopic: booleanishSchema.optional().catch(undefined),
  urgency: urgencySchema.catch(DEFAULT_PUSH.urgency).default(DEFAULT_PUSH.urgency),
  category: z
    .string()
    .trim()
    .min(1)
    .max(AI_OUTPUT_LIMITS.categoryMaxChars)
    .catch('other')
    .default('other')
    .transform((value): string => normalizeAiCategory(value)),
  /** Short structured headline; optional so older prompts keep working. */
  title: z
    .preprocess(
      (value) =>
        typeof value === 'string' ? value.slice(0, AI_OUTPUT_LIMITS.titleMaxChars) : value,
      z.string().max(AI_OUTPUT_LIMITS.titleMaxChars),
    )
    .catch('')
    .default(''),
  summary: z
    .preprocess(
      (value) =>
        typeof value === 'string' ? value.slice(0, AI_OUTPUT_LIMITS.summaryMaxChars) : value,
      z.string().max(AI_OUTPUT_LIMITS.summaryMaxChars),
    )
    .catch('')
    .default(''),
  keyPoints: keyPointsSchema.catch([]).default([]),
  actions: actionsSchema.catch([]).default([]),
  reason: z
    .preprocess(
      (value) =>
        typeof value === 'string' ? value.slice(0, AI_OUTPUT_LIMITS.reasonMaxChars) : value,
      z.string().max(AI_OUTPUT_LIMITS.reasonMaxChars),
    )
    .catch('')
    .default(''),
  tags: tagsSchema.catch([]).default([]),
});
export type AiPatch = z.infer<typeof aiPatchSchema>;

export class AiError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AiError';
  }
}

/** The provider did not finish the response within the configured response budget. */
export class AiTimeoutError extends AiError {
  constructor(timeoutMs: number) {
    super(`AI response budget of ${timeoutMs}ms was exhausted before the reply completed`);
    this.name = 'AiTimeoutError';
  }
}

/**
 * Non-2xx provider reply. The response body is deliberately never embedded: it can echo the
 * request, the key or personal data, and this message reaches audit rows.
 */
export class AiHttpError extends AiError {
  readonly status: number;

  constructor(status: number) {
    super(`AI provider responded with HTTP ${status}`);
    this.name = 'AiHttpError';
    this.status = status;
  }
}

export class AiParseError extends AiError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AiParseError';
  }
}

export const AI_REQUEST_FAILURES = [
  'timeout',
  'http_error',
  'request_error',
  'parse_error',
] as const;
export type AiFailureStatus = (typeof AI_REQUEST_FAILURES)[number];

export interface AiTokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

/** Maps any thrown AI-layer error to the pipeline's degradation status. */
export function classifyAiError(err: unknown): AiFailureStatus {
  if (err instanceof AiTimeoutError) return 'timeout';
  if (err instanceof AiHttpError) return 'http_error';
  if (err instanceof AiParseError) return 'parse_error';
  return 'request_error';
}

export interface AiProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  responseLanguage: string;
  timeoutMs: number;
  priority: number;
  enabled: boolean;
  proxyMode?: string;
  proxyUrl?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Provider reply exactly as it arrived, kept whole for the failure history. */
export interface RawProviderResponse {
  status: number;
  body: string;
}

/**
 * Mutable slot the pipeline hands to a module so a failed exchange can be stored verbatim. It is
 * present only when the failure history is enabled; modules must treat it as optional and never
 * put secrets in it.
 */
export interface AiExchangeRecorder {
  /** Complete system prompt exactly as sent. */
  systemPrompt: string;
  /** Placeholder-safe user message exactly as sent. */
  userMessage: string;
  /** Complete response body when the provider replied. */
  rawResponse?: RawProviderResponse;
}

export interface AiModuleContext {
  policy?: AiPolicy;
  provider: AiProviderConfig;
  fetchImpl: FetchLike;
  now: () => number;
  /** Receives provider-reported token usage when the response exposes it. */
  onUsage?: (usage: AiTokenUsage) => void;
  /** Filled by the module so a failed exchange can be recorded for diagnosis. */
  capture?: AiExchangeRecorder;
}

/** Modular AI extension seam. Only a branded `AiSafeEvent` may cross this boundary. */
export interface AiModule<T extends object = AiPatch> {
  readonly id: string;
  run(event: AiSafeEvent, ctx: AiModuleContext): Promise<T>;
}
