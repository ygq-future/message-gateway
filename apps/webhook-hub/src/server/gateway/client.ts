import {
  INTERNAL_REQUEST_ID_HEADER,
  channelAliasListResponseSchema,
  pushDispatchResponseSchema,
  type ChannelAliasSummary,
  type PushDispatchRequest,
  type PushDispatchResponse,
} from '@mg/shared';
import type { FetchLike } from '../ai/types';
import { describeError, ERROR_DETAIL_MAX_CHARS } from '../errors';
import type { WebhookHubDbHandle } from '../db';
import { resolveGatewayBaseUrl } from '../settings';

export const DEFAULT_GATEWAY_TIMEOUT_MS = 5000;
export const GATEWAY_CHANNELS_CACHE_TTL_MS = 30_000;

export class GatewayRequestError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number, options?: ErrorOptions) {
    super(message, options);
    this.name = 'GatewayRequestError';
    this.status = status;
  }
}

export interface GatewayClientOptions {
  handle: WebhookHubDbHandle;
  internalApiToken: string;
  fetchImpl?: FetchLike;
  now?: () => number;
  defaultBaseUrl?: string;
  timeoutMs?: number;
}

export interface ChannelsSyncResult {
  channels: ChannelAliasSummary[];
  fetchedAt: number | null;
  /** True when the live call failed and the last cached snapshot (or an empty list) is returned. */
  stale: boolean;
  error?: string;
}

/**
 * Hub → Chat Gateway internal HTTP client.
 * Channel snapshots are cached briefly and degrade to the last snapshot when the gateway is down;
 * dispatches carry a deterministic request id for gateway-side idempotency.
 */
export class GatewayClient {
  private readonly handle: WebhookHubDbHandle;
  private readonly internalApiToken: string;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly defaultBaseUrl: string;
  private readonly timeoutMs: number;
  private cache: { channels: ChannelAliasSummary[]; fetchedAt: number } | null = null;
  private inflightChannels: Promise<ChannelsSyncResult> | null = null;

  constructor(options: GatewayClientOptions) {
    this.handle = options.handle;
    this.internalApiToken = options.internalApiToken;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.defaultBaseUrl = options.defaultBaseUrl ?? resolveGatewayBaseUrl(options.handle);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_GATEWAY_TIMEOUT_MS;
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(
        `${resolveGatewayBaseUrl(this.handle, this.defaultBaseUrl)}${path}`,
        {
          ...init,
          headers: {
            authorization: `Bearer ${this.internalApiToken}`,
            accept: 'application/json',
            ...(init.headers as Record<string, string> | undefined),
          },
          signal: controller.signal,
        },
      );
    } catch (err) {
      if (controller.signal.aborted) {
        throw new GatewayRequestError(`Gateway request timed out after ${this.timeoutMs}ms`);
      }
      throw new GatewayRequestError(`Gateway request failed: ${describeError(err)}`, undefined, {
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchChannels(): Promise<ChannelsSyncResult> {
    const fetchedAt = this.now();
    try {
      const response = await this.request('/internal/v1/channels', { method: 'GET' });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new GatewayRequestError(
          `Gateway returned HTTP ${response.status}${detail ? `: ${detail.slice(0, ERROR_DETAIL_MAX_CHARS)}` : ''}`,
          response.status,
        );
      }
      const parsed = channelAliasListResponseSchema.safeParse(await response.json());
      if (!parsed.success) {
        throw new GatewayRequestError('Gateway returned an invalid channel list payload');
      }
      this.cache = { channels: parsed.data.channels, fetchedAt };
      return { channels: parsed.data.channels, fetchedAt, stale: false };
    } catch (err) {
      if (this.cache) {
        return {
          channels: this.cache.channels,
          fetchedAt: this.cache.fetchedAt,
          stale: true,
          error: describeError(err),
        };
      }
      return { channels: [], fetchedAt: null, stale: true, error: describeError(err) };
    }
  }

  async listChannels(options?: { force?: boolean }): Promise<ChannelsSyncResult> {
    if (
      !options?.force &&
      this.cache &&
      this.now() - this.cache.fetchedAt < GATEWAY_CHANNELS_CACHE_TTL_MS
    ) {
      return { channels: this.cache.channels, fetchedAt: this.cache.fetchedAt, stale: false };
    }
    if (this.inflightChannels) return this.inflightChannels;
    this.inflightChannels = this.fetchChannels();
    try {
      return await this.inflightChannels;
    } finally {
      this.inflightChannels = null;
    }
  }

  async dispatch(request: PushDispatchRequest, requestId: string): Promise<PushDispatchResponse> {
    const response = await this.request('/internal/v1/dispatch', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [INTERNAL_REQUEST_ID_HEADER]: requestId,
      },
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new GatewayRequestError(
        `Gateway dispatch failed with HTTP ${response.status}${detail ? `: ${detail.slice(0, ERROR_DETAIL_MAX_CHARS)}` : ''}`,
        response.status,
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (err) {
      throw new GatewayRequestError('Gateway dispatch returned a non-JSON body', undefined, {
        cause: err,
      });
    }
    const parsed = pushDispatchResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new GatewayRequestError('Gateway dispatch returned an invalid payload');
    }
    return parsed.data;
  }
}
