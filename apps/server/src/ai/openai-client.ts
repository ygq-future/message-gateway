import { readResponseJsonWithLimit, readResponseTextWithLimit } from '@mg/shared';
import { AI_DEFAULTS } from '@mg/shared/contracts';
import { z } from 'zod';
import {
  AiError,
  AiHttpError,
  AiParseError,
  AiTimeoutError,
  type AiProviderConfig,
  type AiTokenUsage,
  type ChatMessage,
  type FetchLike,
  type RawProviderResponse,
} from './types';

const usageSchema = z
  .object({
    prompt_tokens: z.number().int().nonnegative().optional(),
    completion_tokens: z.number().int().nonnegative().optional(),
    total_tokens: z.number().int().nonnegative().optional(),
  })
  .optional();

const chatCompletionResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string(),
        }),
      }),
    )
    .min(1),
  usage: usageSchema,
});

export function buildChatCompletionsUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  if (normalized.endsWith('/chat/completions')) return normalized;
  return `${normalized}/chat/completions`;
}

export interface ChatCompletionOptions {
  provider: AiProviderConfig;
  messages: ChatMessage[];
  fetchImpl?: FetchLike;
  temperature?: number;
  /**
   * Optional deadline override for interactive probes.
   */
  timeoutMs?: number;
  /** Receives the full response before parsing, including HTTP errors. */
  onRawResponse?: (response: RawProviderResponse) => void;
}

export interface ChatCompletionResult {
  content: string;
  usage?: AiTokenUsage;
}

function toTokenUsage(usage: z.infer<typeof usageSchema>): AiTokenUsage | undefined {
  if (!usage) return undefined;
  const mapped: AiTokenUsage = {};
  if (usage.prompt_tokens !== undefined) mapped.promptTokens = usage.prompt_tokens;
  if (usage.completion_tokens !== undefined) mapped.completionTokens = usage.completion_tokens;
  if (usage.total_tokens !== undefined) mapped.totalTokens = usage.total_tokens;
  return Object.keys(mapped).length > 0 ? mapped : undefined;
}

/**
 * Minimal zero-dependency OpenAI-compatible Chat Completions client.
 *
 * One deadline covers the whole non-streaming exchange. `fetch` only resolves once response headers
 * arrive, and an upstream that is busy analyzing may withhold those headers for most of the reply
 * window, so a shorter header/connect deadline would abort exactly the calls this budget exists for.
 * The request is never streamed and never sends reasoning/search parameters, so every provider
 * stays compatible.
 */
export async function requestChatCompletionDetailed(
  options: ChatCompletionOptions,
): Promise<ChatCompletionResult> {
  const { provider, messages } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const responseBudgetMs = options.timeoutMs ?? provider.timeoutMs;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, responseBudgetMs);

  try {
    const response = await fetchImpl(buildChatCompletionsUrl(provider.baseUrl), {
      method: 'POST',
      redirect: 'manual',
      headers: {
        authorization: `Bearer ${provider.apiKey}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        model: provider.model,
        messages,
        temperature: options.temperature ?? AI_DEFAULTS.temperature,
        stream: false,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    });

    // Reuse the same body for diagnostics and parsing.
    let rawText: string | undefined;
    if (options.onRawResponse) {
      rawText = await readResponseTextWithLimit(response);
      options.onRawResponse({ status: response.status, body: rawText });
    }

    if (!response.ok) throw new AiHttpError(response.status);

    let payload: unknown;
    try {
      payload =
        rawText !== undefined
          ? (JSON.parse(rawText) as unknown)
          : await readResponseJsonWithLimit(response);
    } catch (err) {
      if (timedOut) throw new AiTimeoutError(responseBudgetMs);
      throw new AiParseError('AI provider returned a non-JSON HTTP body', { cause: err });
    }

    const parsed = chatCompletionResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new AiParseError('AI provider response is missing choices[0].message.content');
    }
    return {
      content: parsed.data.choices[0]?.message.content ?? '',
      usage: toTokenUsage(parsed.data.usage),
    };
  } catch (err) {
    if (err instanceof AiError) throw err;
    if (timedOut) throw new AiTimeoutError(responseBudgetMs);
    throw new AiError('AI request failed before a response was received', { cause: err });
  } finally {
    clearTimeout(timer);
  }
}

/** Convenience wrapper returning only the assistant message content. */
export async function requestChatCompletion(options: ChatCompletionOptions): Promise<string> {
  const result = await requestChatCompletionDetailed(options);
  return result.content;
}

const modelListResponseSchema = z.object({
  data: z.array(z.union([z.string(), z.object({ id: z.string() })])),
});

export function buildModelsUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  if (normalized.endsWith('/models')) return normalized;
  return `${normalized}/models`;
}

export interface ModelListOptions {
  baseUrl: string;
  apiKey?: string;
  /** Probe deadline; defaults to the interactive `AI_DEFAULTS.probeTimeoutMs`. */
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

/** Fetches the provider's `GET /models` catalogue for the model picker. */
export async function requestModelList(options: ModelListOptions): Promise<string[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? AI_DEFAULTS.probeTimeoutMs;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchImpl(buildModelsUrl(options.baseUrl), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
        accept: 'application/json',
      },
      signal: controller.signal,
    });

    if (!response.ok) throw new AiHttpError(response.status);

    let payload: unknown;
    try {
      payload = await readResponseJsonWithLimit(response);
    } catch (err) {
      if (timedOut) throw new AiTimeoutError(timeoutMs);
      throw new AiParseError('AI provider returned a non-JSON model list', { cause: err });
    }
    const parsed = modelListResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new AiParseError('AI provider response is missing a data[] model list');
    }

    const models = new Set<string>();
    for (const entry of parsed.data.data) {
      const id = typeof entry === 'string' ? entry : entry.id;
      const trimmed = id.trim();
      if (trimmed.length > 0) models.add(trimmed);
    }
    return [...models].sort((a, b) => a.localeCompare(b));
  } catch (err) {
    if (timedOut && !(err instanceof AiError)) throw new AiTimeoutError(timeoutMs);
    if (err instanceof AiError) throw err;
    throw new AiError('Model list request failed before a response was received', { cause: err });
  } finally {
    clearTimeout(timer);
  }
}
