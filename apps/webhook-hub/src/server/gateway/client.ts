import {
  INTERNAL_REQUEST_ID_HEADER,
  channelAliasListResponseSchema,
  gatewayDeliveryLookupResponseSchema,
  gatewayOverviewSummarySchema,
  pushDispatchResponseSchema,
  type ChannelAliasSummary,
  type GatewayDeliveryStatusItem,
  type GatewayOverviewSummary,
  type PushDispatchRequest,
  type PushDispatchResponse,
} from '@mg/shared';
import { DEFAULT_GATEWAY_TIMEOUT_MS, GATEWAY_CHANNELS_CACHE_TTL_MS } from '../../defaults';
import type { FetchLike } from '../ai/types';
import { describeError, ERROR_DETAIL_MAX_CHARS } from '../errors';
import type { WebhookHubDbHandle } from '../db';
import { resolveGatewayBaseUrl } from '../settings';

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
  /** Federation resolver; a paired Chat Gateway overrides the stored URL and token. */
  resolvePeer?: (serviceId: string) => { url: string; token: string } | undefined;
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
  private readonly resolvePeer: GatewayClientOptions['resolvePeer'];
  private cache: { channels: ChannelAliasSummary[]; fetchedAt: number } | null = null;
  private inflightChannels: Promise<ChannelsSyncResult> | null = null;
  private owner?: { url: string; token: string };

  constructor(options: GatewayClientOptions) {
    this.handle = options.handle;
    this.internalApiToken = options.internalApiToken;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.defaultBaseUrl = options.defaultBaseUrl ?? resolveGatewayBaseUrl(options.handle);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_GATEWAY_TIMEOUT_MS;
    this.resolvePeer = options.resolvePeer;
  }

  private connection() {
    const peer = this.resolvePeer?.('chat-gateway');
    return (
      peer ?? {
        url: resolveGatewayBaseUrl(this.handle, this.defaultBaseUrl),
        token: this.internalApiToken,
      }
    );
  }

  private async request(
    path: string,
    init: RequestInit,
    peer = this.connection(),
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const baseUrl = peer.url.replace(/\/+$/, '');
    try {
      return await this.fetchImpl(`${baseUrl}${path}`, {
        ...init,
        redirect: 'error',
        headers: {
          authorization: `Bearer ${peer.token}`,
          accept: 'application/json',
          ...(init.headers as Record<string, string> | undefined),
        },
        signal: controller.signal,
      });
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

  private async fetchChannels(peer: { url: string; token: string }): Promise<ChannelsSyncResult> {
    const fetchedAt = this.now();
    try {
      const response = await this.request('/internal/v1/channels', { method: 'GET' }, peer);
      if (!response.ok) {
        const detail = await response.text();
        throw new GatewayRequestError(
          `Gateway returned HTTP ${response.status}${detail ? `: ${detail.slice(0, ERROR_DETAIL_MAX_CHARS)}` : ''}`,
          response.status,
        );
      }
      const parsed = channelAliasListResponseSchema.safeParse(await response.json());
      if (!parsed.success) {
        throw new GatewayRequestError('Gateway returned an invalid channel list payload');
      }
      if (peer !== this.owner) throw new GatewayRequestError('Gateway connection changed');
      this.cache = { channels: parsed.data.channels, fetchedAt };
      return { channels: parsed.data.channels, fetchedAt, stale: false };
    } catch (err) {
      if (this.cache && this.owner === peer) {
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
    const peer = this.connection();
    if (!this.owner || this.owner.url !== peer.url || this.owner.token !== peer.token) {
      this.cache = null;
      this.inflightChannels = null;
      this.owner = peer;
    }
    if (
      !options?.force &&
      this.cache &&
      this.now() - this.cache.fetchedAt < GATEWAY_CHANNELS_CACHE_TTL_MS
    ) {
      return { channels: this.cache.channels, fetchedAt: this.cache.fetchedAt, stale: false };
    }
    if (this.inflightChannels) return this.inflightChannels;
    const request = this.fetchChannels(this.owner);
    this.inflightChannels = request;
    try {
      return await this.inflightChannels;
    } finally {
      if (this.inflightChannels === request) this.inflightChannels = null;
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

  private async requestJson(
    path: string,
    init: RequestInit = { method: 'GET' },
  ): Promise<
    | { ok: true; status: number; data: Record<string, unknown> }
    | { ok: false; status: number; data: Record<string, unknown> }
  > {
    const response = await this.request(path, init);
    let data: Record<string, unknown> = {};
    try {
      const parsed: unknown = await response.json();
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      data = {};
    }
    if (!response.ok) {
      return { ok: false, status: response.status, data };
    }
    return { ok: true, status: response.status, data };
  }

  async listDestinations(): Promise<{
    ok: boolean;
    destinations: ChannelAliasSummary[];
    stale: boolean;
    error?: string;
    offline?: boolean;
  }> {
    try {
      const res = await this.requestJson('/internal/v1/destinations', { method: 'GET' });
      if (!res.ok) {
        return {
          ok: false,
          destinations: this.cache?.channels ?? [],
          stale: true,
          offline: res.status >= 500 || res.status === 401 || res.status === 403,
          error:
            typeof res.data.error === 'string'
              ? res.data.error
              : `Gateway returned HTTP ${res.status}`,
        };
      }
      const list = Array.isArray(res.data.destinations)
        ? (res.data.destinations as ChannelAliasSummary[])
        : [];
      return { ok: true, destinations: list, stale: false };
    } catch (err) {
      return {
        ok: false,
        destinations: this.cache?.channels ?? [],
        stale: true,
        offline: true,
        error: describeError(err),
      };
    }
  }

  async forwardJson(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    try {
      const init: RequestInit =
        body !== undefined
          ? {
              method,
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            }
          : { method };
      const res = await this.requestJson(path, init);
      return { status: res.status, data: res.data };
    } catch (err) {
      return {
        status: 503,
        data: {
          ok: false,
          code: 'gateway_offline',
          error: describeError(err),
        },
      };
    }
  }

  async lookupDeliveries(params: {
    dispatchIds?: string[];
    eventIds?: string[];
  }): Promise<
    | { ok: true; deliveries: GatewayDeliveryStatusItem[] }
    | { ok: false; offline: boolean; error: string }
  > {
    const query = new URLSearchParams();
    if (params.dispatchIds?.length) query.set('dispatchIds', params.dispatchIds.join(','));
    if (params.eventIds?.length) query.set('eventIds', params.eventIds.join(','));
    const qs = query.toString();
    if (!qs) return { ok: true, deliveries: [] };

    try {
      const res = await this.requestJson(`/internal/v1/deliveries?${qs}`, { method: 'GET' });
      if (!res.ok) {
        return {
          ok: false,
          offline: true,
          error:
            typeof res.data.error === 'string'
              ? res.data.error
              : `Gateway returned HTTP ${res.status}`,
        };
      }
      const parsed = gatewayDeliveryLookupResponseSchema.safeParse(res.data);
      if (!parsed.success) {
        return {
          ok: false,
          offline: true,
          error: 'Gateway returned invalid delivery lookup payload',
        };
      }
      return { ok: true, deliveries: parsed.data.deliveries };
    } catch (err) {
      return { ok: false, offline: true, error: describeError(err) };
    }
  }

  async getOverview(): Promise<
    { ok: true; overview: GatewayOverviewSummary } | { ok: false; offline: boolean; error: string }
  > {
    try {
      const res = await this.requestJson('/internal/v1/overview', { method: 'GET' });
      if (!res.ok) {
        return {
          ok: false,
          offline: true,
          error:
            typeof res.data.error === 'string'
              ? res.data.error
              : `Gateway returned HTTP ${res.status}`,
        };
      }
      const parsed = gatewayOverviewSummarySchema.safeParse(res.data);
      if (!parsed.success) {
        return { ok: false, offline: true, error: 'Gateway returned invalid overview payload' };
      }
      return { ok: true, overview: parsed.data };
    } catch (err) {
      return { ok: false, offline: true, error: describeError(err) };
    }
  }
}
