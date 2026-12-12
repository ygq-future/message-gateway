import { z } from 'zod';
import type { AiSafeEvent } from '../redaction/ai-safe-event';

export const AI_URGENCIES = ['low', 'normal', 'high', 'critical'] as const;
export type AiUrgency = (typeof AI_URGENCIES)[number];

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
const tagsSchema = z.preprocess(
  (value) => {
    if (typeof value === 'string') {
      return value
        .split(',')
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0);
    }
    return value;
  },
  z.array(z.string().trim().min(1).max(64)).max(20),
);

export const aiPatchSchema = z.object({
  shouldNotify: booleanishSchema.catch(true).default(true),
  urgency: urgencySchema.catch('normal').default('normal'),
  category: z.string().trim().min(1).max(64).catch('other').default('other'),
  summary: z
    .preprocess(
      (value) => (typeof value === 'string' ? value.slice(0, 4000) : value),
      z.string().max(4000),
    )
    .catch('')
    .default(''),
  reason: z
    .preprocess(
      (value) => (typeof value === 'string' ? value.slice(0, 2000) : value),
      z.string().max(2000),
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

export class AiTimeoutError extends AiError {
  constructor(timeoutMs: number) {
    super(`AI request timed out after ${timeoutMs}ms`);
    this.name = 'AiTimeoutError';
  }
}

export class AiHttpError extends AiError {
  readonly status: number;

  constructor(status: number, detail: string) {
    super(`AI provider responded with HTTP ${status}${detail ? `: ${detail}` : ''}`);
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

export type AiFailureStatus = 'timeout' | 'http_error' | 'request_error' | 'parse_error';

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
  timeoutMs: number;
  priority: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiModuleContext {
  provider: AiProviderConfig;
  fetchImpl: FetchLike;
  now: () => number;
  /** Receives provider-reported token usage when the response exposes it. */
  onUsage?: (usage: AiTokenUsage) => void;
}

/** Modular AI extension seam. Only a branded `AiSafeEvent` may cross this boundary. */
export interface AiModule<T extends object = AiPatch> {
  readonly id: string;
  run(event: AiSafeEvent, ctx: AiModuleContext): Promise<T>;
}
