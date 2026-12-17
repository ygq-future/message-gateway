import {
  INTERNAL_MAIL_SOURCE_KEY,
  mailOutboxLookupResponseSchema,
  mailboxListResponseSchema,
  type MailOutboxLookupItem,
  type MailboxSummary,
} from '@mg/shared';
import { DEFAULT_MAIL_SOURCE_TIMEOUT_MS, MAIL_SOURCE_CACHE_TTL_MS } from '../../defaults';
import type { FetchLike } from '../ai/types';
import { describeError } from '../errors';

export interface PeerConnection {
  url: string;
  token: string;
}

export type ResolvePeer = (serviceId: string) => PeerConnection | undefined;

export interface MailSourceClientOptions {
  resolvePeer: ResolvePeer;
  fetchImpl?: FetchLike;
  now?: () => number;
  timeoutMs?: number;
}

export interface MailboxDiscovery {
  paired: boolean;
  sourceKey: typeof INTERNAL_MAIL_SOURCE_KEY;
  mailboxes: MailboxSummary[];
  fetchedAt: number | null;
  stale: boolean;
  error?: string;
}

/**
 * Hub → Mail Collector discovery client. Mailboxes are always read-only and discovered from the
 * paired Mail Collector internal API, never stored as editable external sources.
 */
export class MailSourceClient {
  private readonly resolvePeer: ResolvePeer;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private cache: { mailboxes: MailboxSummary[]; fetchedAt: number } | null = null;
  private inflight: Promise<MailboxDiscovery> | null = null;
  private owner?: PeerConnection;

  constructor(options: MailSourceClientOptions) {
    this.resolvePeer = options.resolvePeer;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_MAIL_SOURCE_TIMEOUT_MS;
  }

  async listMailboxes(options?: { force?: boolean }): Promise<MailboxDiscovery> {
    const peer = this.resolvePeer('mail-collector');
    if (peer?.url !== this.owner?.url || peer?.token !== this.owner?.token) {
      this.owner = peer;
      this.cache = null;
      this.inflight = null;
    }
    if (!peer) {
      return {
        paired: false,
        sourceKey: INTERNAL_MAIL_SOURCE_KEY,
        mailboxes: [],
        fetchedAt: null,
        stale: true,
        error: 'Mail Collector is not paired with Webhook Hub',
      };
    }
    if (
      !options?.force &&
      this.cache &&
      this.now() - this.cache.fetchedAt < MAIL_SOURCE_CACHE_TTL_MS
    ) {
      return {
        paired: true,
        sourceKey: INTERNAL_MAIL_SOURCE_KEY,
        mailboxes: this.cache.mailboxes,
        fetchedAt: this.cache.fetchedAt,
        stale: false,
      };
    }
    if (this.inflight) return this.inflight;
    const request = this.fetchMailboxes(peer);
    this.inflight = request;
    try {
      return await this.inflight;
    } finally {
      if (this.inflight === request) this.inflight = null;
    }
  }

  private async fetchMailboxes(peer: PeerConnection): Promise<MailboxDiscovery> {
    const fetchedAt = this.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(
        `${peer.url.replace(/\/+$/, '')}/internal/v1/mailboxes`,
        {
          method: 'GET',
          redirect: 'error',
          headers: {
            authorization: `Bearer ${peer.token}`,
            accept: 'application/json',
          },
          signal: controller.signal,
        },
      );
      if (!response.ok) {
        const detail = await response.text();
        throw new Error(
          `Mail Collector returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ''}`,
        );
      }
      const parsed = mailboxListResponseSchema.safeParse(await response.json());
      if (!parsed.success) {
        throw new Error('Mail Collector returned an invalid mailbox list payload');
      }
      if (this.owner?.url !== peer.url || this.owner.token !== peer.token)
        throw new Error('Mail Collector connection changed');
      this.cache = { mailboxes: parsed.data.mailboxes, fetchedAt };
      return {
        paired: true,
        sourceKey: INTERNAL_MAIL_SOURCE_KEY,
        mailboxes: parsed.data.mailboxes,
        fetchedAt,
        stale: false,
      };
    } catch (err) {
      const message = describeError(err);
      if (this.cache && this.owner?.url === peer.url && this.owner.token === peer.token) {
        return {
          paired: true,
          sourceKey: INTERNAL_MAIL_SOURCE_KEY,
          mailboxes: this.cache.mailboxes,
          fetchedAt: this.cache.fetchedAt,
          stale: true,
          error: message,
        };
      }
      return {
        paired: true,
        sourceKey: INTERNAL_MAIL_SOURCE_KEY,
        mailboxes: [],
        fetchedAt: null,
        stale: true,
        error: message,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async forwardJson(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const peer = this.resolvePeer('mail-collector');
    if (!peer) {
      return {
        status: 503,
        data: {
          ok: false,
          code: 'module_unpaired',
          error: 'Mail Collector is not paired with Webhook Hub',
        },
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(`${peer.url.replace(/\/+$/, '')}${path}`, {
        method,
        redirect: 'error',
        headers: {
          authorization: `Bearer ${peer.token}`,
          accept: 'application/json',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
      let data: Record<string, unknown> = {};
      try {
        const parsed: unknown = await response.json();
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          data = parsed as Record<string, unknown>;
        }
      } catch {
        data = {};
      }
      if (response.ok && (method === 'POST' || method === 'PATCH' || method === 'DELETE')) {
        this.cache = null;
      }
      return { status: response.status, data };
    } catch (err) {
      return {
        status: 503,
        data: {
          ok: false,
          code: 'module_offline',
          error: describeError(err),
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async lookupOutbox(eventIds: readonly string[]): Promise<{
    ok: boolean;
    items: MailOutboxLookupItem[];
    error?: string;
  }> {
    if (eventIds.length === 0) return { ok: true, items: [] };
    const qs = new URLSearchParams({ eventIds: eventIds.join(',') }).toString();
    const res = await this.forwardJson('GET', `/internal/v1/outbox?${qs}`);
    if (res.status < 200 || res.status >= 300) {
      return {
        ok: false,
        items: [],
        error: typeof res.data.error === 'string' ? res.data.error : 'Outbox lookup failed',
      };
    }
    const parsed = mailOutboxLookupResponseSchema.safeParse(res.data);
    if (!parsed.success) {
      return { ok: false, items: [], error: 'Invalid outbox lookup payload' };
    }
    return { ok: true, items: parsed.data.items };
  }
}
