import {
  MAIL_DISPATCH_GENERATION_MAX,
  mailEventStatusResponseSchema,
  type MailEventStatusCallback,
} from '@mg/shared';
import { DEFAULT_MAIL_CALLBACK_TIMEOUT_MS } from '../../defaults';
import type { FetchLike } from '../ai/types';
import { describeError } from '../errors';

export interface MailCallbackTarget {
  url: string;
  token: string;
}

export type ResolveMailTarget = () => MailCallbackTarget | undefined;

export type MailCallbackOutcome =
  | { ok: true; outcome: 'applied' | 'duplicate' | 'stale' | 'unknown' }
  /** Mail is unreachable or returned 5xx; the callback stays queued for another attempt. */
  | { ok: false; retryable: true; error: string }
  /**
   * Mail permanently rejected this callback (400/404/410/422) or speaks an older protocol.
   * Retrying cannot help, so the row is abandoned with a reason operators can read.
   */
  | { ok: false; retryable: false; error: string };

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/** The worker persists a receipt until Mail acknowledges it or delivery is abandoned. */
export class MailCallbackClient {
  private readonly resolveTarget: ResolveMailTarget;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: {
    resolveTarget: ResolveMailTarget;
    fetchImpl?: FetchLike;
    timeoutMs?: number;
  }) {
    this.resolveTarget = options.resolveTarget;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_MAIL_CALLBACK_TIMEOUT_MS;
  }

  async post(callback: MailEventStatusCallback): Promise<MailCallbackOutcome> {
    const target = this.resolveTarget();
    if (!target) {
      return {
        ok: false,
        retryable: true,
        error: 'Mail Collector is not paired; callback cannot be addressed',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(
        `${target.url.replace(/\/+$/, '')}/internal/v1/event-status`,
        {
          method: 'POST',
          redirect: 'error',
          headers: {
            authorization: `Bearer ${target.token}`,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify(callback),
          signal: controller.signal,
        },
      );

      if (!response.ok) {
        const message = `Mail Collector responded ${response.status}`;
        return isRetryableStatus(response.status)
          ? { ok: false, retryable: true, error: message }
          : { ok: false, retryable: false, error: message };
      }

      const raw: unknown = await response.json();
      const parsed = mailEventStatusResponseSchema.safeParse(raw);
      if (!parsed.success) {
        return { ok: false, retryable: true, error: 'Invalid Mail Collector acknowledgement' };
      }
      return { ok: true, outcome: parsed.data.outcome };
    } catch (err) {
      if (controller.signal.aborted) {
        return {
          ok: false,
          retryable: true,
          error: `Mail Collector callback timed out after ${this.timeoutMs}ms`,
        };
      }
      return {
        ok: false,
        retryable: true,
        error: `Mail Collector callback failed: ${describeError(err)}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Clamps a sender-provided generation into the contract's accepted range. */
export function parseDispatchGeneration(raw: string | undefined | null): number {
  if (raw === undefined || raw === null) return 0;
  const trimmed = raw.trim();
  if (!/^\d{1,10}$/.test(trimmed)) return 0;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0) return 0;
  return Math.min(value, MAIL_DISPATCH_GENERATION_MAX);
}
