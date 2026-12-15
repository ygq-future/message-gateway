import { AI_DEFAULTS } from '../../ai-config';
import { extractJsonObject } from './parsing';
import { requestChatCompletion, requestModelList } from './openai-client';
import { classifyAiError, AiHttpError, type AiProviderConfig, type FetchLike } from './types';

/** Closed probe outcome vocabulary shared by the admin API and the node UI. */
export type AiProbeStatus = 'ok' | 'timeout' | 'http_error' | 'parse_error' | 'request_error';

export interface AiProbeResult {
  ok: boolean;
  status: AiProbeStatus;
  latencyMs: number;
  /** Operator-facing explanation: HTTP status, malformed JSON or expired deadline. */
  error?: string;
}

const PROBE_MESSAGES = [
  {
    role: 'system' as const,
    content: 'Respond with a single JSON object and no prose.',
  },
  { role: 'user' as const, content: '{"probe":"ok","reply":"pong"}' },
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
  options: { fetchImpl: FetchLike; now: () => number; timeoutMs?: number },
): Promise<AiProbeResult> {
  const startedAt = options.now();
  const deadlineMs = options.timeoutMs ?? AI_DEFAULTS.probeTimeoutMs;
  try {
    const content = await requestChatCompletion({
      provider,
      fetchImpl: options.fetchImpl,
      messages: PROBE_MESSAGES,
      timeoutMs: deadlineMs,
    });
    extractJsonObject(content);
    return { ok: true, status: 'ok', latencyMs: options.now() - startedAt };
  } catch (err) {
    return {
      ok: false,
      status: classifyAiError(err),
      latencyMs: options.now() - startedAt,
      error: describeProbeFailure(err, deadlineMs),
    };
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
