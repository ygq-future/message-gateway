import type {
  ChannelAliasSummary,
  GatewayDeliveryStatusItem,
  GatewayOverviewSummary,
  PushDispatchRequest,
  PushDispatchResponse,
} from '@mg/shared';
import type { GatewayDeliveryLookupOutcome } from '../audit/delivery-status';

export class GatewayRequestError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number, options?: ErrorOptions) {
    super(message, options);
    this.name = 'GatewayRequestError';
    this.status = status;
  }
}

export interface ChannelsSyncResult {
  channels: ChannelAliasSummary[];
  fetchedAt: number | null;
  stale: boolean;
  error?: string;
}

export interface GatewayDestinationsResult {
  ok: boolean;
  destinations: ChannelAliasSummary[];
  stale: boolean;
  error?: string;
}

export interface GatewayForwardResult {
  status: number;
  data: Record<string, unknown>;
}

/**
 * In-process chat-gateway seam used by the hub. Production wires the concrete adapter in the
 * launcher; focused hub tests inject fakes.
 */
export interface ChatGatewayPort {
  listChannels(options?: { force?: boolean }): Promise<ChannelsSyncResult>;
  dispatch(request: PushDispatchRequest, requestId: string): Promise<PushDispatchResponse>;
  listDestinations(): Promise<GatewayDestinationsResult>;
  forwardJson(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<GatewayForwardResult>;
  lookupDeliveries(params: {
    dispatchIds?: string[];
    eventIds?: string[];
  }): Promise<GatewayDeliveryLookupOutcome>;
  getOverview(): Promise<
    { ok: true; overview: GatewayOverviewSummary } | { ok: false; error: string }
  >;
}

export function createUnavailableChatGatewayPort(): ChatGatewayPort {
  return {
    listChannels: () => Promise.resolve({ channels: [], fetchedAt: null, stale: true }),
    dispatch: () =>
      Promise.reject(new GatewayRequestError('Chat gateway is not wired in this hub runtime')),
    listDestinations: () => Promise.resolve({ ok: false, destinations: [], stale: true }),
    forwardJson: () =>
      Promise.resolve({
        status: 503,
        data: { ok: false, code: 'gateway_unavailable', error: 'Chat gateway is not wired' },
      }),
    lookupDeliveries: () =>
      Promise.resolve({ ok: false, offline: true, error: 'Chat gateway is not wired' }),
    getOverview: () => Promise.resolve({ ok: false, error: 'Chat gateway is not wired' }),
  };
}

export type { GatewayDeliveryStatusItem };
