import { createHash } from 'node:crypto';
import { z } from 'zod';
import { PROVIDER_DEFAULTS, QUOTA_DEFAULTS } from '../defaults';
import { quotaDailyLimitSchema, type QuotaRecordInput, type QuotaRecordResult } from '../db';
import { applyVerificationCodeFormat, type PushContentFormatter } from './formatting';
import {
  PushDeliveryError,
  buildFetchInit,
  composeProviderMessage,
  flattenMarkdownLinks,
  formatProviderApiCode,
  httpUrlSchema,
  readProviderJson,
  toProviderNetworkError,
  type FetchLike,
  type ProviderCredentialVerifyInput,
  type ProviderCredentialVerifyResult,
  type PushDeliveryResult,
  type PushProvider,
  type PushProviderSendInput,
  type PushProviderTypeMetadata,
} from './types';

export const qqOfficialConfigSchema = z
  .object({
    appId: z.string().trim().min(1, 'QQ Bot appId is required'),
    sandbox: z.boolean().optional(),
    apiBaseUrl: httpUrlSchema.optional(),
    tokenUrl: httpUrlSchema.optional(),
    dailyQuotaLimit: quotaDailyLimitSchema.optional(),
    dailyQuotaWarningThreshold: quotaDailyLimitSchema.optional(),
  })
  .refine(
    (cfg) =>
      cfg.dailyQuotaLimit === undefined ||
      cfg.dailyQuotaWarningThreshold === undefined ||
      cfg.dailyQuotaWarningThreshold <= cfg.dailyQuotaLimit,
    {
      error: 'dailyQuotaWarningThreshold must not exceed dailyQuotaLimit',
      path: ['dailyQuotaWarningThreshold'],
    },
  );
export type QqOfficialAccountConfig = z.infer<typeof qqOfficialConfigSchema>;

export const qqOfficialSecretSchema = z.object({
  appSecret: z.string().trim().min(1, 'QQ Bot appSecret is required'),
});
export type QqOfficialAccountSecret = z.infer<typeof qqOfficialSecretSchema>;

const QQ_AUTH_EXPIRED_CODES = new Set([401, 11242, 11244]);

// Official QQ Bot API codes indicating Markdown format, template, or permission rejection.
const QQ_MARKDOWN_FALLBACK_CODES = new Set([
  11253, 22006, 304023, 304024, 304036, 304061, 340069, 50056, 40034008, 40034009, 40034010,
  40034011,
]);

// Codes that indicate quota/policy/membership errors where plain-text fallback cannot succeed.
const QQ_NO_FALLBACK_CODES = new Set([40034006, 40034100, 40034101]);

const MARKDOWN_FALLBACK_MESSAGE_RE =
  /markdown|msg_type|permission|template|无权限|模板|格式|不支持/i;

interface CachedAccessToken {
  token: string;
  expiresAtMs: number;
  fingerprint: string;
}

interface QqTokenResponseBody {
  access_token?: unknown;
  expires_in?: unknown;
  code?: unknown;
  message?: unknown;
}

interface QqMessageResponseBody {
  id?: unknown;
  code?: unknown;
  message?: unknown;
  err_code?: unknown;
}

export interface QqOfficialProviderOptions {
  fetch?: FetchLike;
  now?: () => number;
  earlyRefreshMs?: number;
  recordQuota?: (input: QuotaRecordInput) => QuotaRecordResult;
}

export function resolveQqApiBaseUrl(config: QqOfficialAccountConfig): string {
  if (config.apiBaseUrl) {
    return config.apiBaseUrl.replace(/\/+$/, '');
  }
  return config.sandbox ? PROVIDER_DEFAULTS.qqSandboxApiBaseUrl : PROVIDER_DEFAULTS.qqApiBaseUrl;
}

function computeCredentialFingerprint(
  config: QqOfficialAccountConfig,
  secret: QqOfficialAccountSecret,
): string {
  const tokenUrl = config.tokenUrl ?? PROVIDER_DEFAULTS.qqTokenUrl;
  return createHash('sha256')
    .update(`${config.appId}\0${secret.appSecret}\0${tokenUrl}`)
    .digest('hex');
}

function extractNumericCode(body: QqMessageResponseBody | null): number | undefined {
  if (!body) return undefined;
  const raw = body.code ?? body.err_code;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function extractErrorMessage(
  body: QqMessageResponseBody | null,
  fallbackText: string,
  status: number,
): string {
  if (body && typeof body.message === 'string' && body.message.trim().length > 0) {
    return body.message.trim();
  }
  if (fallbackText.trim().length > 0) {
    return fallbackText.trim().slice(0, PROVIDER_DEFAULTS.errorMessageMaxChars);
  }
  return `QQ Bot API returned HTTP ${status}`;
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function isAuthExpiredFailure(status: number, providerCode: number | undefined): boolean {
  if (status === 401) return true;
  return providerCode !== undefined && QQ_AUTH_EXPIRED_CODES.has(providerCode);
}

function shouldFallbackToPlainText(
  status: number,
  providerCode: number | undefined,
  message: string,
): boolean {
  if (status === 401 || isRetryableHttpStatus(status)) return false;
  if (providerCode !== undefined && QQ_NO_FALLBACK_CODES.has(providerCode)) {
    return false;
  }
  if (providerCode !== undefined && QQ_MARKDOWN_FALLBACK_CODES.has(providerCode)) {
    return true;
  }
  if (status === 400 || status === 403 || status === 422) {
    return MARKDOWN_FALLBACK_MESSAGE_RE.test(message);
  }
  return false;
}

/**
 * Official QQ Bot Markdown docs support bold (`**...**`) and blockquotes (`> ...`) but do not
 * document backtick inline code. Render standalone OTP lines as quoted bold callouts and inline
 * codes as bold text; plain-text fallback emits bare digits.
 */
export const qqOfficialContentFormatter: PushContentFormatter = {
  formatVerificationCode(code, format, placement = 'inline') {
    if (format !== 'markdown') return code;
    return placement === 'standalone' ? `> **${code}**` : `**${code}**`;
  },
};

export class QqOfficialPushProvider implements PushProvider {
  readonly type = 'qq_official' as const;
  readonly formatter: PushContentFormatter = qqOfficialContentFormatter;
  readonly metadata: PushProviderTypeMetadata = {
    type: 'qq_official',
    displayName: 'QQ Official Bot',
    multiAccount: true,
    supportedTargetTypes: ['c2c', 'group'],
    hasDailyQuota: true,
    defaultDailyQuotaLimit: QUOTA_DEFAULTS.qqDailyLimit,
    supportsProxy: true,
    secretField: 'appSecret',
  };

  private readonly fetchFn: FetchLike;
  private readonly now: () => number;
  private readonly earlyRefreshMs: number;
  private readonly recordQuota?: (input: QuotaRecordInput) => QuotaRecordResult;
  private readonly tokenCache = new Map<string, CachedAccessToken>();
  private readonly inFlightTokens = new Map<string, Promise<string>>();

  constructor(options?: QqOfficialProviderOptions) {
    this.fetchFn = options?.fetch ?? ((input, init) => fetch(input, init));
    this.now = options?.now ?? (() => Date.now());
    this.earlyRefreshMs = options?.earlyRefreshMs ?? PROVIDER_DEFAULTS.qqTokenEarlyRefreshMs;
    this.recordQuota = options?.recordQuota;
  }

  parseConfig(raw: unknown): QqOfficialAccountConfig {
    return qqOfficialConfigSchema.parse(raw);
  }

  parseSecret(raw: unknown): QqOfficialAccountSecret {
    return qqOfficialSecretSchema.parse(raw);
  }

  parseOptionalSecretUpdate(raw: Record<string, unknown>): QqOfficialAccountSecret | undefined {
    const incoming = raw.appSecret;
    if (typeof incoming !== 'string' || incoming.trim().length === 0) {
      return undefined;
    }
    return qqOfficialSecretSchema.parse({ appSecret: incoming });
  }

  invalidateAccountCache(accountId: string): void {
    this.tokenCache.delete(accountId);
    this.inFlightTokens.delete(accountId);
  }

  async verifyCredentials(
    input: ProviderCredentialVerifyInput,
  ): Promise<ProviderCredentialVerifyResult> {
    const startedAt = this.now();
    const config = this.parseConfig(input.config);
    const secret = this.parseSecret(input.secret);
    const { expiresInSec } = await this.requestFreshAccessToken(
      config,
      secret,
      input.proxyUrl,
      input.signal,
    );
    return {
      providerType: this.type,
      identity: {
        id: config.appId,
        sandbox: Boolean(config.sandbox),
        tokenExpiresInSec: expiresInSec,
      },
      latencyMs: Math.max(0, this.now() - startedAt),
    };
  }

  /**
   * Resolves a valid `QQBot` access token for an account (used by both delivery and temporary WS binding).
   */
  async resolveAccessToken(
    accountId: string,
    config: QqOfficialAccountConfig,
    secret: QqOfficialAccountSecret,
    proxyUrl: string | null,
    signal?: AbortSignal,
    forceRefresh = false,
  ): Promise<string> {
    return this.getAppAccessToken(accountId, config, secret, proxyUrl, signal, forceRefresh);
  }

  private async getAppAccessToken(
    accountId: string,
    config: QqOfficialAccountConfig,
    secret: QqOfficialAccountSecret,
    proxyUrl: string | null,
    signal?: AbortSignal,
    forceRefresh = false,
  ): Promise<string> {
    const fingerprint = computeCredentialFingerprint(config, secret);
    const currentNow = this.now();

    if (!forceRefresh) {
      const cached = this.tokenCache.get(accountId);
      if (
        cached &&
        cached.fingerprint === fingerprint &&
        currentNow < cached.expiresAtMs - this.earlyRefreshMs
      ) {
        return cached.token;
      }

      const inFlight = this.inFlightTokens.get(accountId);
      if (inFlight) {
        return inFlight;
      }
    }

    const requestPromise = this.fetchFreshAccessToken(
      accountId,
      config,
      secret,
      fingerprint,
      proxyUrl,
      signal,
    ).finally(() => {
      if (this.inFlightTokens.get(accountId) === requestPromise) {
        this.inFlightTokens.delete(accountId);
      }
    });

    this.inFlightTokens.set(accountId, requestPromise);
    return requestPromise;
  }

  private async requestFreshAccessToken(
    config: QqOfficialAccountConfig,
    secret: QqOfficialAccountSecret,
    proxyUrl: string | null,
    signal?: AbortSignal,
  ): Promise<{ accessToken: string; expiresInSec: number }> {
    const tokenUrl = config.tokenUrl ?? PROVIDER_DEFAULTS.qqTokenUrl;
    let response: Response;
    try {
      response = await this.fetchFn(
        tokenUrl,
        buildFetchInit(
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              appId: config.appId,
              clientSecret: secret.appSecret,
            }),
            signal,
          },
          proxyUrl,
        ),
      );
    } catch (err) {
      throw toProviderNetworkError('QQ Bot getAppAccessToken', err, {
        timeout: 'QQ_TOKEN_TIMEOUT',
        network: 'QQ_TOKEN_NETWORK_ERROR',
      });
    }

    const parsed = await readProviderJson<QqTokenResponseBody>(response);
    const body = parsed.ok ? parsed.data : null;

    if (!response.ok) {
      const providerCode =
        body && typeof body.code === 'number' && Number.isFinite(body.code) ? body.code : undefined;
      const msg =
        body && typeof body.message === 'string' && body.message.trim().length > 0
          ? body.message.trim()
          : `QQ Bot getAppAccessToken failed with HTTP ${response.status}`;
      throw new PushDeliveryError(msg, {
        code:
          providerCode !== undefined
            ? `QQ_TOKEN_${providerCode}`
            : `QQ_TOKEN_HTTP_${response.status}`,
        retryable: isRetryableHttpStatus(response.status) || providerCode === 100001,
        httpStatus: response.status,
        providerCode,
      });
    }

    if (!body) {
      throw new PushDeliveryError('QQ Bot getAppAccessToken returned non-JSON response', {
        code: 'QQ_TOKEN_INVALID_RESPONSE',
        retryable: true,
        httpStatus: response.status,
      });
    }

    // Official QQ Bot API may return HTTP 200 with a non-zero business error code.
    if (body.code !== undefined && Number(body.code) !== 0) {
      const providerCode = Number(body.code);
      const message =
        typeof body.message === 'string' && body.message.trim().length > 0
          ? body.message.trim()
          : `QQ Bot getAppAccessToken rejected with code ${providerCode}`;
      throw new PushDeliveryError(message, {
        code: `QQ_TOKEN_${providerCode}`,
        retryable: providerCode === 100001,
        httpStatus: response.status,
        providerCode: Number.isFinite(providerCode) ? providerCode : undefined,
      });
    }

    const accessToken = typeof body.access_token === 'string' ? body.access_token.trim() : '';
    const expiresInSec = Number(body.expires_in);
    if (!accessToken || !Number.isFinite(expiresInSec) || expiresInSec <= 0) {
      throw new PushDeliveryError('QQ Bot getAppAccessToken response missing token or expires_in', {
        code: 'QQ_TOKEN_INVALID_RESPONSE',
        retryable: true,
        httpStatus: response.status,
      });
    }

    return { accessToken, expiresInSec };
  }

  private async fetchFreshAccessToken(
    accountId: string,
    config: QqOfficialAccountConfig,
    secret: QqOfficialAccountSecret,
    fingerprint: string,
    proxyUrl: string | null,
    signal?: AbortSignal,
  ): Promise<string> {
    const { accessToken, expiresInSec } = await this.requestFreshAccessToken(
      config,
      secret,
      proxyUrl,
      signal,
    );

    this.tokenCache.set(accountId, {
      token: accessToken,
      expiresAtMs: this.now() + expiresInSec * 1000,
      fingerprint,
    });

    return accessToken;
  }

  private async postMessageWithAuthRetry(
    accountId: string,
    config: QqOfficialAccountConfig,
    secret: QqOfficialAccountSecret,
    proxyUrl: string | null,
    signal: AbortSignal | undefined,
    endpoint: string,
    payload: Record<string, unknown>,
  ): Promise<
    | { ok: true; messageId?: string }
    | { ok: false; status: number; providerCode?: number; message: string }
  > {
    let token = await this.getAppAccessToken(accountId, config, secret, proxyUrl, signal);

    for (let authAttempt = 0; authAttempt < 2; authAttempt += 1) {
      let response: Response;
      try {
        response = await this.fetchFn(
          endpoint,
          buildFetchInit(
            {
              method: 'POST',
              headers: {
                Authorization: `QQBot ${token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(payload),
              signal,
            },
            proxyUrl,
          ),
        );
      } catch (err) {
        throw toProviderNetworkError('QQ Bot send message', err, {
          timeout: 'QQ_SEND_TIMEOUT',
          network: 'QQ_SEND_NETWORK_ERROR',
        });
      }

      const parsed = await readProviderJson<QqMessageResponseBody>(response);
      const body = parsed.ok ? parsed.data : null;
      const providerCode = extractNumericCode(body);

      if (response.ok && (providerCode === undefined || providerCode === 0)) {
        const messageId =
          body && typeof body.id === 'string' && body.id.trim().length > 0
            ? body.id.trim()
            : undefined;
        return { ok: true, messageId };
      }

      if (authAttempt === 0 && isAuthExpiredFailure(response.status, providerCode)) {
        this.invalidateAccountCache(accountId);
        token = await this.getAppAccessToken(accountId, config, secret, proxyUrl, signal, true);
        continue;
      }

      const message = extractErrorMessage(body, parsed.ok ? '' : parsed.text, response.status);
      return {
        ok: false,
        status: response.status,
        providerCode,
        message,
      };
    }

    return {
      ok: false,
      status: 401,
      message: 'QQ Bot authentication failed after token refresh',
    };
  }

  async send(input: PushProviderSendInput): Promise<PushDeliveryResult> {
    const { account, targetType, targetId, message, settings, proxyUrl, signal } = input;
    if (targetType !== 'c2c' && targetType !== 'group') {
      throw new PushDeliveryError(
        `QQ Official Bot does not support targetType "${targetType}" (expected "c2c" or "group")`,
        {
          code: 'INVALID_TARGET_TYPE',
          retryable: false,
        },
      );
    }

    const config = this.parseConfig(account.config);
    const secret = this.parseSecret(account.secret);
    const baseUrl = resolveQqApiBaseUrl(config);
    const endpoint =
      targetType === 'c2c'
        ? `${baseUrl}/v2/users/${encodeURIComponent(targetId)}/messages`
        : `${baseUrl}/v2/groups/${encodeURIComponent(targetId)}/messages`;

    const formattedPlainContent = applyVerificationCodeFormat(
      message.content,
      message.metadata,
      'text',
      this.formatter,
    );
    const plainText = composeProviderMessage(message.title, formattedPlainContent, 'text');
    let usedFallbackFormat = false;
    let providerMessageId: string | undefined;

    if (message.format === 'markdown') {
      const formattedMarkdownContent = applyVerificationCodeFormat(
        message.content,
        message.metadata,
        'markdown',
        this.formatter,
      );
      const markdownBody = composeProviderMessage(
        message.title,
        formattedMarkdownContent,
        'markdown',
      );
      const primary = await this.postMessageWithAuthRetry(
        account.id,
        config,
        secret,
        proxyUrl,
        signal,
        endpoint,
        {
          msg_type: 2,
          markdown: {
            content: markdownBody,
          },
        },
      );

      if (primary.ok) {
        providerMessageId = primary.messageId;
      } else if (shouldFallbackToPlainText(primary.status, primary.providerCode, primary.message)) {
        const fallbackText = composeProviderMessage(
          message.title,
          flattenMarkdownLinks(formattedPlainContent),
          'text',
        );
        const fallback = await this.postMessageWithAuthRetry(
          account.id,
          config,
          secret,
          proxyUrl,
          signal,
          endpoint,
          {
            msg_type: 0,
            content: fallbackText,
          },
        );
        if (!fallback.ok) {
          throw new PushDeliveryError(fallback.message, {
            code: formatProviderApiCode('QQ', fallback.status, fallback.providerCode),
            retryable: isRetryableHttpStatus(fallback.status),
            httpStatus: fallback.status,
            providerCode: fallback.providerCode,
          });
        }
        usedFallbackFormat = true;
        providerMessageId = fallback.messageId;
      } else {
        throw new PushDeliveryError(primary.message, {
          code: formatProviderApiCode('QQ', primary.status, primary.providerCode),
          retryable: isRetryableHttpStatus(primary.status),
          httpStatus: primary.status,
          providerCode: primary.providerCode,
        });
      }
    } else {
      const plainResult = await this.postMessageWithAuthRetry(
        account.id,
        config,
        secret,
        proxyUrl,
        signal,
        endpoint,
        {
          msg_type: 0,
          content: plainText,
        },
      );
      if (!plainResult.ok) {
        throw new PushDeliveryError(plainResult.message, {
          code: formatProviderApiCode('QQ', plainResult.status, plainResult.providerCode),
          retryable: isRetryableHttpStatus(plainResult.status),
          httpStatus: plainResult.status,
          providerCode: plainResult.providerCode,
        });
      }
      providerMessageId = plainResult.messageId;
    }

    const dailyLimit = config.dailyQuotaLimit ?? settings.qqDailyQuotaLimit;
    const warningThreshold =
      config.dailyQuotaWarningThreshold ?? settings.qqDailyQuotaWarningThreshold;

    const quotaRecord = this.recordQuota?.({
      providerAccountId: account.id,
      providerType: this.type,
      targetType,
      targetId,
      dailyLimit,
      warningThreshold,
      nowMs: this.now(),
    });

    return {
      providerMessageId,
      usedFallbackFormat,
      chunkCount: 1,
      ...(quotaRecord
        ? {
            quota: {
              quotaDate: quotaRecord.quotaDate,
              sentCount: quotaRecord.sentCount,
              dailyLimit: quotaRecord.dailyLimit,
              warningThreshold: quotaRecord.warningThreshold,
              warningTriggered: quotaRecord.warningTriggered,
            },
          }
        : {}),
    };
  }
}
