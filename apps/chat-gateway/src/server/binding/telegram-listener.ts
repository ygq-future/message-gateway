import { BINDING_DEFAULTS, PAGINATION_DEFAULTS, PROVIDER_DEFAULTS } from '../../defaults';
import { translateProviderError } from '../diagnostics';
import {
  PushDeliveryError,
  buildFetchInit,
  isAbortOrTimeoutError,
  redactTelegramSecrets,
  telegramConfigSchema,
  telegramSecretSchema,
  type ProviderAccountRuntime,
  type TelegramAccountConfig,
  type TelegramAccountSecret,
} from '../providers';
import { matchBindCommand, readNonEmptyString, type BindingListenerContext } from './types';

interface TelegramUpdateMessage {
  text?: unknown;
  caption?: unknown;
  chat?: {
    id?: unknown;
    type?: unknown;
    title?: unknown;
    username?: unknown;
    first_name?: unknown;
    last_name?: unknown;
  };
  from?: {
    first_name?: unknown;
    last_name?: unknown;
    username?: unknown;
  };
}

interface TelegramUpdateItem {
  update_id?: unknown;
  message?: TelegramUpdateMessage;
  channel_post?: TelegramUpdateMessage;
  edited_message?: TelegramUpdateMessage;
}

function extractTelegramSenderLabel(msg: TelegramUpdateMessage): string | null {
  const chatTitle = readNonEmptyString(msg.chat?.title);
  const fromName = [
    readNonEmptyString(msg.from?.first_name),
    readNonEmptyString(msg.from?.last_name),
  ]
    .filter((part): part is string => part !== null)
    .join(' ');
  const fromUsername = readNonEmptyString(msg.from?.username);
  const fromDisplay = fromName || (fromUsername ? `@${fromUsername}` : null);

  if (chatTitle && fromDisplay) {
    return `${chatTitle} (${fromDisplay})`;
  }
  if (chatTitle) {
    return chatTitle;
  }
  if (fromDisplay) {
    return fromDisplay;
  }

  const chatName = [
    readNonEmptyString(msg.chat?.first_name),
    readNonEmptyString(msg.chat?.last_name),
  ]
    .filter((part): part is string => part !== null)
    .join(' ');
  if (chatName) return chatName;

  const chatUsername = readNonEmptyString(msg.chat?.username);
  return chatUsername ? `@${chatUsername}` : null;
}

/**
 * Runs a short-lived Telegram Bot `getUpdates` polling loop that immediately aborts
 * on `BIND xxxxxx` match, session cancel, TTL expiry, or non-retryable conflict (401/409).
 */
export async function runTelegramBindingPoller(
  ctx: BindingListenerContext,
  account: ProviderAccountRuntime,
  proxyUrl: string | null,
): Promise<void> {
  let config: TelegramAccountConfig;
  let secret: TelegramAccountSecret;
  try {
    config = telegramConfigSchema.parse(account.config);
    secret = telegramSecretSchema.parse(account.secret);
  } catch (err) {
    ctx.markFailed(
      err instanceof Error ? err.message : String(err),
      translateProviderError('telegram', err),
    );
    return;
  }

  const baseUrl = (config.apiBaseUrl ?? PROVIDER_DEFAULTS.telegramApiBaseUrl).replace(/\/+$/, '');
  const endpoint = `${baseUrl}/bot${encodeURIComponent(secret.botToken)}/getUpdates`;

  ctx.trackPoller();
  ctx.logger.info('binding:tg', 'Started temporary Telegram getUpdates poller', {
    sessionId: ctx.sessionId,
    account: account.name,
    proxy: proxyUrl ? 'configured' : 'direct',
  });
  ctx.markListening();

  let nextOffset: number | undefined;
  let consecutiveTransientErrors = 0;

  try {
    while (!ctx.isStopped()) {
      const remainingMs = ctx.expiresAtMs - ctx.now();
      if (remainingMs <= 0) {
        ctx.markExpired();
        return;
      }

      const pollTimeoutSec = Math.max(
        0,
        Math.min(ctx.telegramPollTimeoutSec, Math.floor(remainingMs / 1000)),
      );

      let response: Response;
      try {
        response = await ctx.fetchFn(
          endpoint,
          buildFetchInit(
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                ...(nextOffset !== undefined ? { offset: nextOffset } : {}),
                limit: PAGINATION_DEFAULTS.telegramUpdatesLimit,
                timeout: pollTimeoutSec,
                allowed_updates: ['message', 'channel_post', 'edited_message'],
              }),
              signal: ctx.signal,
            },
            proxyUrl,
          ),
        );
        consecutiveTransientErrors = 0;
      } catch (err) {
        if (ctx.isStopped()) return;
        consecutiveTransientErrors += 1;
        const safeMsg = redactTelegramSecrets(err instanceof Error ? err.message : String(err));
        const wrapped = new PushDeliveryError(
          isAbortOrTimeoutError(err)
            ? 'Telegram getUpdates request timed out'
            : `Telegram getUpdates network error: ${safeMsg}`,
          {
            code: isAbortOrTimeoutError(err)
              ? 'TELEGRAM_POLL_TIMEOUT'
              : 'TELEGRAM_POLL_NETWORK_ERROR',
            retryable: true,
            cause: err,
          },
        );
        if (consecutiveTransientErrors >= 2) {
          ctx.markFailed(wrapped.message, translateProviderError('telegram', wrapped));
          return;
        }
        await ctx.sleep(ctx.telegramPollIntervalMs);
        continue;
      }

      if (ctx.isStopped()) return;

      const rawText = await response.text();
      let body: {
        ok?: unknown;
        result?: unknown;
        error_code?: unknown;
        description?: unknown;
      } | null = null;
      if (rawText.trim().length > 0) {
        try {
          body = JSON.parse(rawText) as {
            ok?: unknown;
            result?: unknown;
            error_code?: unknown;
            description?: unknown;
          };
        } catch {
          body = null;
        }
      }

      if (!response.ok || body?.ok !== true || !Array.isArray(body.result)) {
        const errorCode =
          typeof body?.error_code === 'number' && Number.isFinite(body.error_code)
            ? body.error_code
            : undefined;
        const description =
          typeof body?.description === 'string' && body.description.trim().length > 0
            ? redactTelegramSecrets(body.description.trim())
            : rawText.trim().length > 0
              ? redactTelegramSecrets(
                  rawText.trim().slice(0, PROVIDER_DEFAULTS.errorMessageMaxChars),
                )
              : `Telegram getUpdates returned HTTP ${response.status}`;
        const retryable = response.status === 429 || response.status >= 500;
        const err = new PushDeliveryError(description, {
          code:
            errorCode !== undefined
              ? `TELEGRAM_API_${errorCode}`
              : `TELEGRAM_HTTP_${response.status}`,
          retryable,
          httpStatus: response.status,
          providerCode: errorCode,
        });

        if (!retryable || consecutiveTransientErrors >= 2) {
          ctx.markFailed(err.message, translateProviderError('telegram', err));
          return;
        }
        consecutiveTransientErrors += 1;
        await ctx.sleep(ctx.telegramPollIntervalMs);
        continue;
      }

      const updates = body.result as TelegramUpdateItem[];
      if (updates.length > 0) {
        ctx.logger.debug('binding:tg', 'Received Telegram updates batch', {
          sessionId: ctx.sessionId,
          count: updates.length,
        });
      }
      for (const update of updates) {
        if (typeof update.update_id === 'number' && Number.isFinite(update.update_id)) {
          nextOffset =
            nextOffset === undefined
              ? update.update_id + 1
              : Math.max(nextOffset, update.update_id + 1);
        }

        const msg = update.message ?? update.channel_post ?? update.edited_message;
        if (!msg) continue;

        const text = readNonEmptyString(msg.text) ?? readNonEmptyString(msg.caption) ?? '';
        const matched = matchBindCommand(text, ctx.code);
        const rawChatId = msg.chat?.id;
        ctx.logger.debug('binding:tg', 'Inspecting Telegram message update', {
          sessionId: ctx.sessionId,
          matched,
          chatType: readNonEmptyString(msg.chat?.type) ?? undefined,
          contentPreview: text.slice(0, BINDING_DEFAULTS.contentPreviewChars),
        });
        if (!matched) continue;

        if (typeof rawChatId !== 'number' && typeof rawChatId !== 'string') continue;
        const rawEventType = update.channel_post
          ? 'channel_post'
          : update.edited_message
            ? 'edited_message'
            : 'message';

        const rawChatType = readNonEmptyString(msg.chat?.type)?.toLowerCase();
        const chatIdStr = String(rawChatId);
        const chatKind: 'private' | 'group' =
          rawChatType === 'private'
            ? 'private'
            : rawChatType === 'group' || rawChatType === 'supergroup' || rawChatType === 'channel'
              ? 'group'
              : chatIdStr.startsWith('-')
                ? 'group'
                : 'private';

        ctx.markMatched({
          targetType: 'chat',
          targetId: chatIdStr,
          senderName: extractTelegramSenderLabel(msg),
          chatKind,
          rawEventType,
          capturedAt: new Date(ctx.now()).toISOString(),
        });
        return;
      }

      if (ctx.isStopped()) return;
      await ctx.sleep(ctx.telegramPollIntervalMs);
    }
  } finally {
    ctx.untrackPoller();
  }
}
