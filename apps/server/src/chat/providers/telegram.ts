import telegramifyMarkdown from 'telegramify-markdown';
import { z } from 'zod';
import { readResponseTextWithLimit } from '@mg/shared';
import { PROVIDER_DEFAULTS } from '../defaults';
import {
  applyVerificationCodeFormat,
  DEFAULT_PUSH_CONTENT_FORMATTER,
  type PushContentFormatter,
} from './formatting';
import {
  PushDeliveryError,
  buildFetchInit,
  countTrailingBackslashes,
  flattenMarkdownLinks,
  httpUrlSchema,
  isAbortOrTimeoutError,
  type FetchLike,
  type ProviderCredentialVerifyInput,
  type ProviderCredentialVerifyResult,
  type PushDeliveryResult,
  type PushProvider,
  type PushProviderSendInput,
  type PushProviderTypeMetadata,
} from './types';

export const telegramConfigSchema = z.object({
  apiBaseUrl: httpUrlSchema.optional(),
  disableWebPagePreview: z.boolean().optional(),
  disableNotification: z.boolean().optional(),
});
export type TelegramAccountConfig = z.infer<typeof telegramConfigSchema>;

export const telegramSecretSchema = z.object({
  botToken: z.string().trim().min(1, 'Telegram botToken is required'),
});
export type TelegramAccountSecret = z.infer<typeof telegramSecretSchema>;

const TELEGRAM_ENTITY_OR_LENGTH_ERROR_RE =
  /can't parse entities|cant parse entities|parse entities|unsupported start tag|message is too long/i;

interface TelegramApiResponse {
  ok?: unknown;
  result?: {
    message_id?: unknown;
  };
  error_code?: unknown;
  description?: unknown;
  parameters?: {
    retry_after?: unknown;
  };
}

export interface TelegramProviderOptions {
  fetch?: FetchLike;
  now?: () => number;
  maxChunkLength?: number;
}

export function redactTelegramSecrets(text: string): string {
  return text.replace(/\/bot[^/\s]+/gi, '/bot<redacted>');
}

/**
 * Splits a message into chunks of at most `maxLength` UTF-16 code units, preferring
 * paragraph boundaries (`\n\n`), line breaks (`\n`), and spaces (` `) before hard cuts.
 */
export function splitTelegramMessage(
  text: string,
  maxLength: number = PROVIDER_DEFAULTS.telegramMaxChunkLength,
  avoidTrailingBackslash = false,
): string[] {
  if (text.length <= maxLength) {
    return [text];
  }

  const chunks: string[] = [];
  let cursor = 0;
  const minSoftBreak = Math.max(1, Math.floor(maxLength * 0.4));

  while (cursor < text.length) {
    const remaining = text.length - cursor;
    if (remaining <= maxLength) {
      const tail = text.slice(cursor);
      if (tail.length > 0) chunks.push(tail);
      break;
    }

    const windowEnd = cursor + maxLength;
    const minSearchStart = cursor + minSoftBreak;
    let splitAt = -1;

    const paraBreak = text.lastIndexOf('\n\n', windowEnd);
    if (paraBreak >= minSearchStart) {
      splitAt = paraBreak;
    }

    if (splitAt === -1) {
      const lineBreak = text.lastIndexOf('\n', windowEnd);
      if (lineBreak >= minSearchStart) {
        splitAt = lineBreak;
      }
    }

    if (splitAt === -1) {
      const spaceBreak = text.lastIndexOf(' ', windowEnd);
      if (spaceBreak >= minSearchStart) {
        splitAt = spaceBreak;
      }
    }

    let consumeSeparator = 0;
    if (splitAt !== -1) {
      if (text.startsWith('\n\n', splitAt)) {
        consumeSeparator = 2;
      } else if (text[splitAt] === '\n' || text[splitAt] === ' ') {
        consumeSeparator = 1;
      }
    } else {
      splitAt = windowEnd;
      const prevCodeUnit = text.charCodeAt(splitAt - 1);
      if (splitAt > cursor + 1 && prevCodeUnit >= 0xd800 && prevCodeUnit <= 0xdbff) {
        splitAt -= 1;
      }
      if (avoidTrailingBackslash && splitAt > cursor + 1) {
        if (countTrailingBackslashes(text, splitAt) % 2 === 1) {
          splitAt -= 1;
        }
      }
    }

    if (splitAt <= cursor) {
      splitAt = Math.min(text.length, cursor + maxLength);
      consumeSeparator = 0;
    }

    const piece = text.slice(cursor, splitAt);
    if (piece.length > 0) {
      chunks.push(piece);
    }

    cursor = splitAt + consumeSeparator;
    while (cursor < text.length && text[cursor] === '\n' && consumeSeparator > 0) {
      cursor += 1;
    }
  }

  return chunks.length > 0 ? chunks : [''];
}

function composeTelegramMarkdown(title: string | undefined, content: string): string {
  const trimmedTitle = title?.trim();
  if (!trimmedTitle) return content;
  return `### ${trimmedTitle}\n\n${content}`;
}

function composeTelegramPlainText(title: string | undefined, content: string): string {
  const trimmedTitle = title?.trim();
  if (!trimmedTitle) return content;
  return `${trimmedTitle}\n${content}`;
}

interface MarkdownChunkPair {
  markdownV2: string;
  plainFallback: string;
}

function buildMarkdownChunkPairs(
  rawMarkdown: string,
  plainText: string,
  maxChunkLength: number,
): MarkdownChunkPair[] {
  const convertedFull = telegramifyMarkdown(rawMarkdown, 'escape').trim();
  if (convertedFull.length > 0 && convertedFull.length <= maxChunkLength) {
    return [{ markdownV2: convertedFull, plainFallback: plainText }];
  }

  const preSplitMax = Math.max(
    1,
    Math.min(PROVIDER_DEFAULTS.telegramRawPreSplitLength, Math.floor(maxChunkLength * 0.85)),
  );
  const rawChunks = splitTelegramMessage(rawMarkdown, preSplitMax);
  const pairs: MarkdownChunkPair[] = [];

  for (const rawChunk of rawChunks) {
    const converted = telegramifyMarkdown(rawChunk, 'escape').trim();
    if (converted.length === 0) continue;
    const flattenedChunk = flattenMarkdownLinks(rawChunk);
    if (converted.length <= maxChunkLength) {
      pairs.push({ markdownV2: converted, plainFallback: flattenedChunk });
      continue;
    }
    const escapedPieces = splitTelegramMessage(converted, maxChunkLength, true);
    const plainPieces = splitTelegramMessage(flattenedChunk, maxChunkLength);
    for (let i = 0; i < escapedPieces.length; i += 1) {
      const mdPiece = escapedPieces[i];
      if (!mdPiece) continue;
      pairs.push({
        markdownV2: mdPiece,
        plainFallback: plainPieces[i] ?? mdPiece,
      });
    }
  }

  return pairs.length > 0 ? pairs : [{ markdownV2: convertedFull, plainFallback: plainText }];
}

function isRetryableTelegramError(status: number, errorCode: number | undefined): boolean {
  if (status === 408 || status === 429 || status >= 500) return true;
  if (errorCode === 429 || (errorCode !== undefined && errorCode >= 500)) return true;
  return false;
}

/**
 * Telegram MarkdownV2 supports inline code (`code`) as a monospace tap-to-copy span, while
 * plain-text fallback emits the bare digits without markup.
 */
export const telegramContentFormatter: PushContentFormatter = DEFAULT_PUSH_CONTENT_FORMATTER;

export class TelegramPushProvider implements PushProvider {
  readonly type = 'telegram' as const;
  readonly formatter: PushContentFormatter = telegramContentFormatter;
  readonly metadata: PushProviderTypeMetadata = {
    type: 'telegram',
    displayName: 'Telegram Bot',
    multiAccount: true,
    supportedTargetTypes: ['chat'],
    hasDailyQuota: false,
    supportsProxy: true,
    secretField: 'botToken',
  };

  private readonly fetchFn: FetchLike;
  private readonly now: () => number;
  private readonly maxChunkLength: number;

  constructor(options?: TelegramProviderOptions) {
    this.fetchFn = options?.fetch ?? ((input, init) => fetch(input, init));
    this.now = options?.now ?? (() => Date.now());
    this.maxChunkLength = options?.maxChunkLength ?? PROVIDER_DEFAULTS.telegramMaxChunkLength;
  }

  parseConfig(raw: unknown): TelegramAccountConfig {
    return telegramConfigSchema.parse(raw ?? {});
  }

  parseSecret(raw: unknown): TelegramAccountSecret {
    return telegramSecretSchema.parse(raw);
  }

  parseOptionalSecretUpdate(raw: Record<string, unknown>): TelegramAccountSecret | undefined {
    const incoming = raw.botToken;
    if (typeof incoming !== 'string' || incoming.trim().length === 0) {
      return undefined;
    }
    return telegramSecretSchema.parse({ botToken: incoming });
  }

  async verifyCredentials(
    input: ProviderCredentialVerifyInput,
  ): Promise<ProviderCredentialVerifyResult> {
    const startedAt = this.now();
    const config = this.parseConfig(input.config);
    const secret = this.parseSecret(input.secret);
    const baseUrl = (config.apiBaseUrl ?? PROVIDER_DEFAULTS.telegramApiBaseUrl).replace(/\/+$/, '');
    const endpoint = `${baseUrl}/bot${encodeURIComponent(secret.botToken)}/getMe`;

    let response: Response;
    try {
      response = await this.fetchFn(
        endpoint,
        buildFetchInit(
          {
            method: 'GET',
            signal: input.signal,
          },
          input.proxyUrl,
        ),
      );
    } catch (err) {
      const safeMessage = redactTelegramSecrets(err instanceof Error ? err.message : String(err));
      throw new PushDeliveryError(
        isAbortOrTimeoutError(err)
          ? 'Telegram Bot getMe request timed out'
          : `Telegram Bot getMe network error: ${safeMessage}`,
        {
          code: isAbortOrTimeoutError(err) ? 'TELEGRAM_SEND_TIMEOUT' : 'TELEGRAM_NETWORK_ERROR',
          retryable: true,
          cause: err,
        },
      );
    }

    const rawText = await readResponseTextWithLimit(response);
    interface TelegramGetMeResponse {
      ok?: unknown;
      result?: {
        id?: unknown;
        first_name?: unknown;
        username?: unknown;
      };
      error_code?: unknown;
      description?: unknown;
    }
    let body: TelegramGetMeResponse | null = null;
    if (rawText.trim().length > 0) {
      try {
        body = JSON.parse(rawText) as TelegramGetMeResponse;
      } catch {
        body = null;
      }
    }

    if (!response.ok || body?.ok !== true || !body.result) {
      const errorCode =
        typeof body?.error_code === 'number' && Number.isFinite(body.error_code)
          ? body.error_code
          : undefined;
      const description =
        typeof body?.description === 'string' && body.description.trim().length > 0
          ? redactTelegramSecrets(body.description.trim())
          : rawText.trim().length > 0
            ? redactTelegramSecrets(rawText.trim().slice(0, PROVIDER_DEFAULTS.errorMessageMaxChars))
            : `Telegram API returned HTTP ${response.status}`;
      throw new PushDeliveryError(description, {
        code:
          errorCode !== undefined
            ? `TELEGRAM_API_${errorCode}`
            : `TELEGRAM_HTTP_${response.status}`,
        retryable: isRetryableTelegramError(response.status, errorCode),
        httpStatus: response.status,
        providerCode: errorCode,
      });
    }

    const botId =
      typeof body.result.id === 'number' || typeof body.result.id === 'string'
        ? String(body.result.id)
        : undefined;
    const botName =
      typeof body.result.first_name === 'string' && body.result.first_name.trim().length > 0
        ? body.result.first_name.trim()
        : undefined;
    const botUsername =
      typeof body.result.username === 'string' && body.result.username.trim().length > 0
        ? body.result.username.trim()
        : undefined;

    return {
      providerType: this.type,
      identity: {
        ...(botId ? { id: botId } : {}),
        ...(botName ? { name: botName } : {}),
        ...(botUsername ? { username: botUsername } : {}),
      },
      latencyMs: Math.max(0, this.now() - startedAt),
    };
  }

  private async postSendMessage(
    config: TelegramAccountConfig,
    secret: TelegramAccountSecret,
    targetId: string,
    proxyUrl: string | null,
    signal: AbortSignal | undefined,
    text: string,
    parseMode?: 'MarkdownV2',
  ): Promise<
    | { ok: true; messageId?: string }
    | { ok: false; status: number; errorCode?: number; description: string; retryAfterMs?: number }
  > {
    const baseUrl = (config.apiBaseUrl ?? PROVIDER_DEFAULTS.telegramApiBaseUrl).replace(/\/+$/, '');
    const endpoint = `${baseUrl}/bot${encodeURIComponent(secret.botToken)}/sendMessage`;

    const payload: Record<string, unknown> = {
      chat_id: targetId,
      text,
      ...(parseMode ? { parse_mode: parseMode } : {}),
      ...(config.disableWebPagePreview ? { disable_web_page_preview: true } : {}),
      ...(config.disableNotification ? { disable_notification: true } : {}),
    };

    let response: Response;
    try {
      response = await this.fetchFn(
        endpoint,
        buildFetchInit(
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
            signal,
          },
          proxyUrl,
        ),
      );
    } catch (err) {
      const safeMessage = redactTelegramSecrets(err instanceof Error ? err.message : String(err));
      throw new PushDeliveryError(
        isAbortOrTimeoutError(err)
          ? 'Telegram Bot sendMessage request timed out'
          : `Telegram Bot sendMessage network error: ${safeMessage}`,
        {
          code: isAbortOrTimeoutError(err) ? 'TELEGRAM_SEND_TIMEOUT' : 'TELEGRAM_NETWORK_ERROR',
          retryable: true,
          cause: err,
        },
      );
    }

    const rawText = await readResponseTextWithLimit(response);
    let body: TelegramApiResponse | null = null;
    if (rawText.trim().length > 0) {
      try {
        body = JSON.parse(rawText) as TelegramApiResponse;
      } catch {
        body = null;
      }
    }

    if (response.ok && body?.ok === true) {
      const rawId = body.result?.message_id;
      const messageId =
        typeof rawId === 'number' || typeof rawId === 'string' ? String(rawId) : undefined;
      return { ok: true, messageId };
    }

    const errorCode =
      typeof body?.error_code === 'number' && Number.isFinite(body.error_code)
        ? body.error_code
        : undefined;
    const description =
      typeof body?.description === 'string' && body.description.trim().length > 0
        ? redactTelegramSecrets(body.description.trim())
        : rawText.trim().length > 0
          ? redactTelegramSecrets(rawText.trim().slice(0, PROVIDER_DEFAULTS.errorMessageMaxChars))
          : `Telegram API returned HTTP ${response.status}`;

    const retryAfterSec =
      typeof body?.parameters?.retry_after === 'number' &&
      Number.isFinite(body.parameters.retry_after) &&
      body.parameters.retry_after > 0
        ? body.parameters.retry_after
        : undefined;

    return {
      ok: false,
      status: response.status,
      errorCode,
      description,
      retryAfterMs: retryAfterSec !== undefined ? retryAfterSec * 1000 : undefined,
    };
  }

  private async sendPlainChunks(
    config: TelegramAccountConfig,
    secret: TelegramAccountSecret,
    targetId: string,
    proxyUrl: string | null,
    signal: AbortSignal | undefined,
    plainText: string,
    messageIds: string[],
  ): Promise<number> {
    const chunks = splitTelegramMessage(plainText, this.maxChunkLength);
    let sentChunks = 0;

    for (const chunk of chunks) {
      const res = await this.postSendMessage(config, secret, targetId, proxyUrl, signal, chunk);
      if (!res.ok) {
        throw new PushDeliveryError(res.description, {
          code:
            res.errorCode !== undefined
              ? `TELEGRAM_API_${res.errorCode}`
              : `TELEGRAM_HTTP_${res.status}`,
          retryable: isRetryableTelegramError(res.status, res.errorCode),
          httpStatus: res.status,
          providerCode: res.errorCode,
          retryAfterMs: res.retryAfterMs,
        });
      }
      if (res.messageId) messageIds.push(res.messageId);
      sentChunks += 1;
    }

    return sentChunks;
  }

  async send(input: PushProviderSendInput): Promise<PushDeliveryResult> {
    if (input.targetType !== 'chat') {
      throw new PushDeliveryError(
        `Telegram Bot does not support targetType "${input.targetType}" (expected "chat")`,
        {
          code: 'INVALID_TARGET_TYPE',
          retryable: false,
        },
      );
    }

    const config = this.parseConfig(input.account.config);
    const secret = this.parseSecret(input.account.secret);
    const formattedPlainContent = applyVerificationCodeFormat(
      input.message.content,
      input.message.metadata,
      'text',
      this.formatter,
    );
    const plainText = composeTelegramPlainText(input.message.title, formattedPlainContent);
    const messageIds: string[] = [];
    let usedFallbackFormat = false;
    let totalSentChunks = 0;

    if (input.message.format === 'text') {
      totalSentChunks = await this.sendPlainChunks(
        config,
        secret,
        input.targetId,
        input.proxyUrl,
        input.signal,
        plainText,
        messageIds,
      );
      return {
        providerMessageId: messageIds.length > 0 ? messageIds.join(',') : undefined,
        usedFallbackFormat: false,
        chunkCount: totalSentChunks,
      };
    }

    const formattedMarkdownContent = applyVerificationCodeFormat(
      input.message.content,
      input.message.metadata,
      'markdown',
      this.formatter,
    );
    const rawMarkdown = composeTelegramMarkdown(input.message.title, formattedMarkdownContent);
    const markdownPlainFallback = composeTelegramPlainText(
      input.message.title,
      flattenMarkdownLinks(formattedPlainContent),
    );
    let pairs: MarkdownChunkPair[];
    try {
      pairs = buildMarkdownChunkPairs(rawMarkdown, markdownPlainFallback, this.maxChunkLength);
    } catch {
      totalSentChunks = await this.sendPlainChunks(
        config,
        secret,
        input.targetId,
        input.proxyUrl,
        input.signal,
        markdownPlainFallback,
        messageIds,
      );
      return {
        providerMessageId: messageIds.length > 0 ? messageIds.join(',') : undefined,
        usedFallbackFormat: true,
        chunkCount: totalSentChunks,
      };
    }

    for (const pair of pairs) {
      const res = await this.postSendMessage(
        config,
        secret,
        input.targetId,
        input.proxyUrl,
        input.signal,
        pair.markdownV2,
        'MarkdownV2',
      );
      if (res.ok) {
        if (res.messageId) messageIds.push(res.messageId);
        totalSentChunks += 1;
        continue;
      }

      if (res.status === 400 && TELEGRAM_ENTITY_OR_LENGTH_ERROR_RE.test(res.description)) {
        usedFallbackFormat = true;
        totalSentChunks += await this.sendPlainChunks(
          config,
          secret,
          input.targetId,
          input.proxyUrl,
          input.signal,
          pair.plainFallback,
          messageIds,
        );
        continue;
      }

      throw new PushDeliveryError(res.description, {
        code:
          res.errorCode !== undefined
            ? `TELEGRAM_API_${res.errorCode}`
            : `TELEGRAM_HTTP_${res.status}`,
        retryable: isRetryableTelegramError(res.status, res.errorCode),
        httpStatus: res.status,
        providerCode: res.errorCode,
        retryAfterMs: res.retryAfterMs,
      });
    }

    return {
      providerMessageId: messageIds.length > 0 ? messageIds.join(',') : undefined,
      usedFallbackFormat,
      chunkCount: totalSentChunks,
    };
  }
}
