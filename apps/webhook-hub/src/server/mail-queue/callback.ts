import { MAIL_DISPATCH_GENERATION_MAX, type MailEventStatusCallback } from '@mg/shared';

export type MailCallbackOutcome =
  | { ok: true; outcome: 'applied' | 'duplicate' | 'stale' | 'unknown' }
  /** Mail is temporarily unreachable; the callback stays queued for another attempt. */
  | { ok: false; retryable: true; error: string }
  /** Mail permanently rejected this callback; retrying cannot help. */
  | { ok: false; retryable: false; error: string };

/** In-process mail status callback seam; production wires this to the mail runtime. */
export interface MailCallbackPort {
  applyStatus(callback: MailEventStatusCallback): Promise<MailCallbackOutcome>;
}

export function createUnavailableMailCallbackPort(): MailCallbackPort {
  return {
    applyStatus: () =>
      Promise.resolve({
        ok: false,
        retryable: true,
        error: 'Mail collector is not wired in this hub runtime',
      }),
  };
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
