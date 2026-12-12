import { z } from 'zod';
import { ERROR_DETAIL_MAX_CHARS } from '../errors';
import {
  AiError,
  AiHttpError,
  AiParseError,
  AiTimeoutError,
  type AiProviderConfig,
  type AiTokenUsage,
  type ChatMessage,
  type FetchLike,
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
 * Minimal zero-dependency OpenAI-compatible Chat Completions client with a hard abort timeout.
 * Returns the assistant content plus provider-reported token usage for audit records.
 */
export async function requestChatCompletionDetailed(
  options: ChatCompletionOptions,
): Promise<ChatCompletionResult> {
  const { provider, messages } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, provider.timeoutMs);

  try {
    const response = await fetchImpl(buildChatCompletionsUrl(provider.baseUrl), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${provider.apiKey}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        model: provider.model,
        messages,
        temperature: options.temperature ?? 0.1,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      let detail = '';
      try {
        detail = (await response.text()).slice(0, ERROR_DETAIL_MAX_CHARS);
      } catch {
        // Ignore unreadable error bodies; the status code still identifies the failure.
      }
      throw new AiHttpError(response.status, detail);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (err) {
      if (timedOut) throw new AiTimeoutError(provider.timeoutMs);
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
    if (timedOut && !(err instanceof AiError)) throw new AiTimeoutError(provider.timeoutMs);
    if (err instanceof AiError) throw err;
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
  timeoutMs: number;
  fetchImpl?: FetchLike;
}

/** Fetches the provider's `GET /models` catalogue for the model picker. */
export async function requestModelList(options: ModelListOptions): Promise<string[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs);

  try {
    const response = await fetchImpl(buildModelsUrl(options.baseUrl), {
      method: 'GET',
      headers: {
        ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
        accept: 'application/json',
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      let detail = '';
      try {
        detail = (await response.text()).slice(0, ERROR_DETAIL_MAX_CHARS);
      } catch {
        // Ignore unreadable error bodies; the status code still identifies the failure.
      }
      throw new AiHttpError(response.status, detail);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (err) {
      if (timedOut) throw new AiTimeoutError(options.timeoutMs);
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
    if (timedOut && !(err instanceof AiError)) throw new AiTimeoutError(options.timeoutMs);
    if (err instanceof AiError) throw err;
    throw new AiError('Model list request failed before a response was received', { cause: err });
  } finally {
    clearTimeout(timer);
  }
}
