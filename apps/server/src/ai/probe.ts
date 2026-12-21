import { AI_DEFAULTS } from '@mg/shared/contracts';
import { extractJsonObject } from './parsing';
import { requestChatCompletionDetailed, requestModelList } from './openai-client';
import {
  classifyAiError,
  AiHttpError,
  type AiFailureStatus,
  type AiProviderConfig,
  type ChatMessage,
  type FetchLike,
  type RawProviderResponse,
} from './types';

/** Closed probe outcome vocabulary shared by the admin API and the node UI. */
export type AiProbeStatus = 'ok' | AiFailureStatus;

export interface AiProbeResult {
  ok: boolean;
  status: AiProbeStatus;
  latencyMs: number;
  /** Operator-facing explanation: HTTP status, malformed JSON or expired deadline. */
  error?: string;
}

/** Everything a failed probe hands to the failure history; no key or auth header is included. */
export interface AiProbeFailure {
  status: Exclude<AiProbeStatus, 'ok'>;
  latencyMs: number;
  error: string;
  systemPrompt: string;
  userMessage: string;
  rawResponse?: RawProviderResponse;
}

const PROBE_MESSAGES: ChatMessage[] = [
  {
    role: 'system',
    content: 'Respond with a single JSON object and no prose.',
  },
  { role: 'user', content: '{"probe":"ok","reply":"pong"}' },
];

/** Actionable wording per failure kind; never includes provider response bodies. */
export function describeProbeFailure(
  err: unknown,
  deadlineMs: number = AI_DEFAULTS.probeTimeoutMs,
): string {
  const status = classifyAiError(err);
  if (status === 'http_error') {
    const code = err instanceof AiHttpError ? err.status : undefined;
    if (code === 401 || code === 403) {
      return `Provider rejected the API key (HTTP ${code}); check the key and its permissions.`;
    }
    if (code === 404) {
      return 'Provider returned HTTP 404; check the Base URL path (usually ending in /v1).';
    }
    if (code === 429) {
      return 'Provider rate-limited the probe (HTTP 429); retry shortly or lower the priority.';
    }
    return `Provider returned HTTP ${code ?? 'error'}; verify the endpoint and model name.`;
  }
  if (status === 'timeout') {
    return `No complete reply within the ${Math.round(deadlineMs / 1000)}s probe deadline; check the network or proxy.`;
  }
  if (status === 'parse_error') {
    return 'Provider replied but the body was not the expected JSON object; check the model and JSON mode support.';
  }
  return err instanceof Error
    ? `Probe request failed before a reply: ${err.message.slice(0, 300)}`
    : 'Probe request failed before a reply.';
}

/**
 * Interactive connectivity probe with its own 15s deadline, independent of the triage budget
 * so the admin UI never waits minutes for an unreachable node.
 */
export async function probeAiProvider(
  provider: AiProviderConfig,
  options: {
    fetchImpl: FetchLike;
    now: () => number;
    timeoutMs?: number;
    /** Receives the failed exchange so an operator can inspect what the node returned. */
    onFailure?: (failure: AiProbeFailure) => void;
  },
): Promise<AiProbeResult> {
  const startedAt = options.now();
  const deadlineMs = options.timeoutMs ?? AI_DEFAULTS.probeTimeoutMs;
  let rawResponse: RawProviderResponse | undefined;
  try {
    const result = await requestChatCompletionDetailed({
      provider,
      fetchImpl: options.fetchImpl,
      messages: PROBE_MESSAGES,
      timeoutMs: deadlineMs,
      ...(options.onFailure
        ? {
            onRawResponse: (response: RawProviderResponse) => {
              rawResponse = response;
            },
          }
        : {}),
    });
    extractJsonObject(result.content);
    return { ok: true, status: 'ok', latencyMs: options.now() - startedAt };
  } catch (err) {
    const latencyMs = options.now() - startedAt;
    const status = classifyAiError(err);
    const error = describeProbeFailure(err, deadlineMs);
    if (options.onFailure) {
      options.onFailure({
        status,
        latencyMs,
        error,
        systemPrompt: PROBE_MESSAGES[0]?.content ?? '',
        userMessage: PROBE_MESSAGES[1]?.content ?? '',
        ...(rawResponse ? { rawResponse } : {}),
      });
    }
    return { ok: false, status, latencyMs, error };
  }
}

export interface AiModelProbeResult {
  ok: boolean;
  models: string[];
  latencyMs: number;
  status?: AiProbeStatus;
  error?: string;
}

/** Model catalogue probe, bounded by the same interactive 15s deadline. */
export async function probeAiModels(options: {
  baseUrl: string;
  apiKey?: string;
  fetchImpl: FetchLike;
  now: () => number;
  timeoutMs?: number;
}): Promise<AiModelProbeResult> {
  const startedAt = options.now();
  try {
    const models = await requestModelList({
      baseUrl: options.baseUrl,
      ...(options.apiKey ? { apiKey: options.apiKey } : {}),
      timeoutMs: options.timeoutMs ?? AI_DEFAULTS.probeTimeoutMs,
      fetchImpl: options.fetchImpl,
    });
    return { ok: true, models, latencyMs: options.now() - startedAt };
  } catch (err) {
    return {
      ok: false,
      models: [],
      status: classifyAiError(err),
      latencyMs: options.now() - startedAt,
      error: describeProbeFailure(err),
    };
  }
}
