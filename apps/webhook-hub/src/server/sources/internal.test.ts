import { describe, expect, it } from 'bun:test';
import { INTERNAL_MAIL_SOURCE_KEY } from '@mg/shared';
import { createUnavailableMailSourcePort } from './internal';

describe('MailSourcePort unavailable fallback', () => {
  it('reports an empty mailbox discovery without throwing', async () => {
    const port = createUnavailableMailSourcePort();
    const result = await port.listMailboxes();
    expect(result.sourceKey).toBe(INTERNAL_MAIL_SOURCE_KEY);
    expect(result.mailboxes).toEqual([]);
    expect(result.fetchedAt).toBeNull();
  });

  it('fails management forwarding with an explicit unavailable error', async () => {
    const port = createUnavailableMailSourcePort();
    const result = await port.forwardJson('POST', '/internal/v1/mailboxes', { name: 'Work' });
    expect(result.status).toBe(503);
    expect(result.data).toMatchObject({
      ok: false,
      code: 'mail_unavailable',
      error: 'Mail collector is not wired',
    });
  });

  it('reports outbox lookups as offline instead of pretending the event is absent', async () => {
    const port = createUnavailableMailSourcePort();
    const result = await port.lookupOutbox(['evt-1']);
    expect(result).toEqual({
      ok: false,
      items: [],
      error: 'Mail collector is not wired',
    });
  });
});
