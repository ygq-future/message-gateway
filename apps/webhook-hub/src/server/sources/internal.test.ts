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
});
