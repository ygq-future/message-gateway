import type { MailEventStatusCallback } from '@mg/shared';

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
