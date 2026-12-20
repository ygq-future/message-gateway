import {
  INTERNAL_MAIL_SOURCE_KEY,
  type MailOutboxLookupItem,
  type MailboxSummary,
} from '@mg/shared';

export interface MailboxDiscovery {
  sourceKey: typeof INTERNAL_MAIL_SOURCE_KEY;
  mailboxes: MailboxSummary[];
  fetchedAt: number | null;
}

export interface MailSourcePort {
  listMailboxes(options?: { force?: boolean }): Promise<MailboxDiscovery>;
  lookupOutbox(eventIds: readonly string[]): Promise<{
    ok: boolean;
    items: MailOutboxLookupItem[];
    error?: string;
  }>;
}

export function createUnavailableMailSourcePort(): MailSourcePort {
  return {
    listMailboxes: () =>
      Promise.resolve({
        sourceKey: INTERNAL_MAIL_SOURCE_KEY,
        mailboxes: [],
        fetchedAt: null,
      }),
    lookupOutbox: () =>
      Promise.resolve({ ok: false, items: [], error: 'Mail collector is not wired' }),
  };
}
