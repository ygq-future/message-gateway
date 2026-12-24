import {
  decryptSecret,
  decryptStoredProxyUrl,
  proxyModeOf,
  pushProviderTypeSchema,
  readResponseTextWithLimit,
  redactProxyCredentials,
  pushTargetTypeSchema,
  type PushFormat,
  type PushProviderType,
  type PushUrgency,
} from '@mg/shared';
import type { ProviderAccount } from '@mg/shared/contracts';
import { z } from 'zod';
import type { GatewaySettings, ProviderAccountRow } from '../db';

export type VerificationCodePlacement = 'standalone' | 'inline';

/**
 * Platform-specific formatter for highlighted snippets (such as verification codes) inside
 * outbound push messages. Each bot provider implements this contract so `routing/render.ts`
 * emits platform-agnostic canonical Markdown while every platform renders codes using its
 * native highlight or tap-to-copy syntax.
 */
export interface PushContentFormatter {
  /** Formats a verification code for the target platform, message format, and line placement. */
  formatVerificationCode(
    code: string,
    format: PushFormat,
    placement?: VerificationCodePlacement,
  ): string;
}

/** Provider-side name for the shared delivery target kind (`c2c` | `group` | `chat`). */
export const providerTargetTypeSchema = pushTargetTypeSchema;
export type ProviderTargetType = z.infer<typeof providerTargetTypeSchema>;

export const httpUrlSchema = z
  .string()
  .trim()
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { error: 'URL must be a valid http:// or https:// URL' },
  );

export type ProviderConfigObject = Record<string, unknown>;
export type ProviderSecretObject = Record<string, unknown>;

export interface ProviderAccountRuntime<
  TConfig extends ProviderConfigObject = ProviderConfigObject,
  TSecret extends ProviderSecretObject = ProviderSecretObject,
> {
  id: string;
  providerType: PushProviderType;
  name: string;
  enabled: boolean;
  /** Persisted policy; the effective URL is resolved per call against the global proxy. */
  proxyMode: string;
  proxyUrl: string | null;
  config: TConfig;
  secret: TSecret;
}

export type PublicProviderAccount = ProviderAccount;

export interface PushProviderTypeMetadata {
  type: PushProviderType;
  displayName: string;
  multiAccount: true;
  supportedTargetTypes: readonly ProviderTargetType[];
  hasDailyQuota: boolean;
  defaultDailyQuotaLimit?: number;
  supportsProxy: boolean;
  secretField: string;
}

export interface PushMessagePayload {
  dispatchId: string;
  deliveryJobId: string;
  title?: string;
  content: string;
  format: PushFormat;
  urgency: PushUrgency;
  metadata: Record<string, unknown>;
}

export interface PushQuotaSnapshot {
  quotaDate: string;
  sentCount: number;
  dailyLimit: number;
  warningThreshold: number;
  warningTriggered: boolean;
}

export interface PushDeliveryResult {
  providerMessageId?: string;
  usedFallbackFormat: boolean;
  chunkCount: number;
  quota?: PushQuotaSnapshot;
}

export type FetchWithProxyInit = RequestInit & {
  proxy?: string;
};

export type FetchLike = (input: string | URL, init?: FetchWithProxyInit) => Promise<Response>;

export interface PushProviderSendInput<
  TConfig extends ProviderConfigObject = ProviderConfigObject,
  TSecret extends ProviderSecretObject = ProviderSecretObject,
> {
  account: ProviderAccountRuntime<TConfig, TSecret>;
  targetType: ProviderTargetType;
  targetId: string;
  message: PushMessagePayload;
  proxyUrl: string | null;
  settings: GatewaySettings;
  signal?: AbortSignal;
}
export interface ProviderCredentialVerifyInput<
  TConfig extends ProviderConfigObject = ProviderConfigObject,
  TSecret extends ProviderSecretObject = ProviderSecretObject,
> {
  config: TConfig;
  secret: TSecret;
  proxyUrl: string | null;
  signal?: AbortSignal;
}

export interface ProviderCredentialIdentity {
  id?: string;
  name?: string;
  username?: string;
  sandbox?: boolean;
  tokenExpiresInSec?: number;
}

export interface ProviderCredentialVerifyResult {
  providerType: PushProviderType;
  identity: ProviderCredentialIdentity;
  latencyMs: number;
}

/**
 * Type-level push provider driver contract.
 * Each registered driver handles one `PushProviderType` (e.g. `qq_official`, `telegram`)
 * and executes against arbitrary multi-account rows stored in `provider_accounts`.
 */
export interface PushProvider {
  readonly type: PushProviderType;
  readonly metadata: PushProviderTypeMetadata;
  readonly formatter?: PushContentFormatter;
  parseConfig(raw: unknown): ProviderConfigObject;
  parseSecret(raw: unknown): ProviderSecretObject;
  parseOptionalSecretUpdate(raw: Record<string, unknown>): ProviderSecretObject | undefined;
  /** Optional hook to enrich sanitized public config from decrypted secret without leaking it. */
  derivePublicConfig?(
    config: ProviderConfigObject,
    secret: ProviderSecretObject,
  ): ProviderConfigObject;
  verifyCredentials(input: ProviderCredentialVerifyInput): Promise<ProviderCredentialVerifyResult>;
  send(input: PushProviderSendInput): Promise<PushDeliveryResult>;
  invalidateAccountCache?(accountId: string): void;
}

export interface PushDeliveryErrorOptions {
  code: string;
  retryable: boolean;
  httpStatus?: number;
  providerCode?: number;
  retryAfterMs?: number;
  cause?: unknown;
}

export class PushDeliveryError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly httpStatus?: number;
  readonly providerCode?: number;
  readonly retryAfterMs?: number;

  constructor(message: string, options: PushDeliveryErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'PushDeliveryError';
    this.code = options.code;
    this.retryable = options.retryable;
    this.httpStatus = options.httpStatus;
    this.providerCode = options.providerCode;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export function providerAccountSecretAad(accountId: string): string {
  return `chat-gateway:provider-account:${accountId}`;
}

export function providerAccountProxyAad(accountId: string): string {
  return `chat-gateway:provider-proxy:${accountId}`;
}

/**
 * Type-level provider registry managing protocol drivers (`qq_official`, `telegram`, ...).
 * Individual bot accounts live in `provider_accounts`, allowing unlimited accounts per type.
 */
export class PushProviderRegistry {
  private readonly providers = new Map<PushProviderType, PushProvider>();

  register(provider: PushProvider): this {
    this.providers.set(provider.type, provider);
    return this;
  }

  has(type: PushProviderType): boolean {
    return this.providers.has(type);
  }

  get(type: PushProviderType): PushProvider {
    const provider = this.providers.get(type);
    if (!provider) {
      throw new PushDeliveryError(`Push provider "${type}" is not registered`, {
        code: 'PROVIDER_NOT_REGISTERED',
        retryable: false,
      });
    }
    return provider;
  }

  listMetadata(): PushProviderTypeMetadata[] {
    return Array.from(this.providers.values()).map((provider) => provider.metadata);
  }

  isTargetTypeSupported(providerType: PushProviderType, targetType: ProviderTargetType): boolean {
    const provider = this.providers.get(providerType);
    if (!provider) return false;
    return provider.metadata.supportedTargetTypes.includes(targetType);
  }

  sanitizeAccountRow(
    row: ProviderAccountRow,
    bindingCount?: number,
    encryptKey?: string,
  ): PublicProviderAccount {
    const providerType = pushProviderTypeSchema.parse(row.providerType);
    const provider = this.get(providerType);
    let parsedRawConfig: unknown;
    try {
      parsedRawConfig = JSON.parse(row.configJson);
    } catch (err) {
      throw new Error(`Invalid provider config JSON for account ${row.id}`, { cause: err });
    }
    let config = provider.parseConfig(parsedRawConfig);
    if (provider.derivePublicConfig && encryptKey) {
      try {
        const secret = provider.parseSecret(
          JSON.parse(decryptSecret(row.secretEnc, encryptKey, providerAccountSecretAad(row.id))),
        );
        config = provider.derivePublicConfig(config, secret);
      } catch {
        // Unreadable secrets must not block listing accounts; never expose secret material.
      }
    }
    return {
      id: row.id,
      providerType,
      name: row.name,
      enabled: row.enabled,
      config,
      proxyMode: proxyModeOf(row),
      proxyUrl: (() => {
        const plain = decryptStoredProxyUrl(
          row.proxyUrl,
          encryptKey,
          providerAccountProxyAad(row.id),
        );
        return plain ? redactProxyCredentials(plain) : null;
      })(),
      hasSecret: true,
      ...(bindingCount !== undefined ? { bindingCount } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  decodeAccountRow(row: ProviderAccountRow, encryptKey: string): ProviderAccountRuntime {
    const providerType = pushProviderTypeSchema.parse(row.providerType);
    const provider = this.get(providerType);

    let parsedRawConfig: unknown;
    try {
      parsedRawConfig = JSON.parse(row.configJson);
    } catch (err) {
      throw new Error(`Invalid provider config JSON for account ${row.id}`, { cause: err });
    }
    const config = provider.parseConfig(parsedRawConfig);

    const plaintextSecretJson = decryptSecret(
      row.secretEnc,
      encryptKey,
      providerAccountSecretAad(row.id),
    );
    let parsedRawSecret: unknown;
    try {
      parsedRawSecret = JSON.parse(plaintextSecretJson);
    } catch (err) {
      throw new Error(`Corrupted encrypted secret payload for provider account ${row.id}`, {
        cause: err,
      });
    }
    const secret = provider.parseSecret(parsedRawSecret);

    return {
      id: row.id,
      providerType,
      name: row.name,
      enabled: row.enabled,
      proxyMode: row.proxyMode,
      proxyUrl: decryptStoredProxyUrl(row.proxyUrl, encryptKey, providerAccountProxyAad(row.id)),
      config,
      secret,
    };
  }

  async send(input: PushProviderSendInput): Promise<PushDeliveryResult> {
    const provider = this.get(input.account.providerType);
    return provider.send(input);
  }

  async verifyCredentials(
    providerType: PushProviderType,
    input: ProviderCredentialVerifyInput,
  ): Promise<ProviderCredentialVerifyResult> {
    const provider = this.get(providerType);
    return provider.verifyCredentials(input);
  }

  invalidateAccountCache(accountId: string, providerType?: PushProviderType): void {
    if (providerType) {
      this.providers.get(providerType)?.invalidateAccountCache?.(accountId);
      return;
    }
    for (const provider of this.providers.values()) {
      provider.invalidateAccountCache?.(accountId);
    }
  }
}

export function buildFetchInit(init: RequestInit, proxyUrl: string | null): FetchWithProxyInit {
  const base: RequestInit = { ...init, redirect: 'manual' };
  if (!proxyUrl) return base;
  return {
    ...base,
    proxy: proxyUrl,
  };
}

export function countTrailingBackslashes(text: string, endExclusive: number): number {
  let count = 0;
  for (let i = endExclusive - 1; i >= 0 && text.charCodeAt(i) === 92; i -= 1) {
    count += 1;
  }
  return count;
}

function findClosingBracket(text: string, start: number): number {
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\n' || ch === '\r') return -1;
    if (ch === ']' && countTrailingBackslashes(text, i) % 2 === 0) return i;
  }
  return -1;
}

function findClosingLinkParen(text: string, start: number): number {
  let depth = 1;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\n' || ch === '\r') return -1;
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Converts inline Markdown links (`[label](https://...)`) to plain `label: url` text for
 * channels falling back from Markdown to plain text so destination URLs remain copyable.
 * Escaped brackets (`\[label](...)`) and non-http(s) targets are left untouched.
 */
export function flattenMarkdownLinks(text: string): string {
  let output = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '[' && countTrailingBackslashes(text, i) % 2 === 0) {
      const closeBracket = findClosingBracket(text, i + 1);
      if (closeBracket > i + 1 && text[closeBracket + 1] === '(') {
        const closeParen = findClosingLinkParen(text, closeBracket + 2);
        if (closeParen !== -1) {
          const rawUrl = text.slice(closeBracket + 2, closeParen).trim();
          if (/^https?:\/\/\S+$/i.test(rawUrl)) {
            const label = text.slice(i + 1, closeBracket).trim();
            output += label.length > 0 && label !== rawUrl ? `${label}: ${rawUrl}` : rawUrl;
            i = closeParen + 1;
            continue;
          }
        }
      }
    }
    output += text[i];
    i += 1;
  }
  return output;
}

const MAX_CAUSE_DEPTH = 5;

/**
 * Checks whether an error (or any wrapped `cause` chain up to depth 5) represents an Abort/Timeout.
 */
export function isAbortOrTimeoutError(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth += 1) {
    if (current.name === 'AbortError' || current.name === 'TimeoutError') {
      return true;
    }
    current = current.cause;
  }
  return false;
}

/** Joins an optional notification title with its body in Markdown or plain text format. */
export function composeProviderMessage(
  title: string | undefined,
  content: string,
  format: 'markdown' | 'text',
): string {
  const trimmedTitle = title?.trim();
  if (!trimmedTitle) return content;
  return format === 'markdown'
    ? `### ${trimmedTitle}\n\n${content}`
    : `${trimmedTitle}\n${content}`;
}

/** Safely reads and parses a bounded JSON HTTP response body. */
export async function readProviderJson<T>(
  res: Response,
): Promise<{ ok: true; data: T; text: string } | { ok: false; text: string }> {
  const text = await readResponseTextWithLimit(res);
  if (text.trim().length === 0) {
    return { ok: true, data: {} as T, text };
  }
  try {
    return { ok: true, data: JSON.parse(text) as T, text };
  } catch {
    return { ok: false, text };
  }
}

/** Formats a transport/abort error into a retryable `PushDeliveryError`. */
export function toProviderNetworkError(
  label: string,
  err: unknown,
  codes: { timeout: string; network: string },
  sanitizeMessage?: (message: string) => string,
): PushDeliveryError {
  const timedOut = isAbortOrTimeoutError(err);
  const rawMessage = err instanceof Error ? err.message : String(err);
  const safeMessage = sanitizeMessage ? sanitizeMessage(rawMessage) : rawMessage;
  return new PushDeliveryError(
    timedOut ? `${label} request timed out` : `${label} network error: ${safeMessage}`,
    {
      code: timedOut ? codes.timeout : codes.network,
      retryable: true,
      cause: err,
    },
  );
}

/** Formats a provider API error code preferring numeric provider codes over HTTP statuses. */
export function formatProviderApiCode(
  prefix: string,
  status: number,
  providerCode?: number,
): string {
  return providerCode !== undefined ? `${prefix}_API_${providerCode}` : `${prefix}_HTTP_${status}`;
}

/** Transient HTTP statuses (request timeout, rate-limit, server errors) that warrant a retry. */
export function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/** Parses a single optional string secret update field, returning `undefined` when blank/absent. */
export function parseOptionalSecretField<
  TKey extends string,
  TSchema extends z.ZodType<Record<TKey, string>>,
>(raw: Record<string, unknown>, field: TKey, schema: TSchema): z.infer<TSchema> | undefined {
  const incoming = raw[field];
  if (typeof incoming !== 'string' || incoming.trim().length === 0) {
    return undefined;
  }
  return schema.parse({ [field]: incoming });
}
