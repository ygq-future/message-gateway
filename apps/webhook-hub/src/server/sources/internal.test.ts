import { describe, expect, it } from 'bun:test';
import { INTERNAL_MAIL_SOURCE_KEY } from '@mg/shared';
import type { FetchLike } from '../ai/types';
import { MailSourceClient } from './internal';

const NOW_MS = 1_700_000_000_000;

function mailbox(id: string) {
  return {
    id,
    name: id,
    emailAddress: `${id}@example.test`,
    providerPreset: 'custom',
    enabled: true,
    folders: ['INBOX'],
    pollIntervalSeconds: 300,
    lastPolledAt: null,
    lastPollStatus: null,
    lastError: null,
    createdAt: '2026-12-12T00:00:00.000Z',
    updatedAt: '2026-12-12T00:00:00.000Z',
  };
}

describe('MailSourceClient', () => {
  it('reports unpaired discovery without making a request', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = () => {
      calls += 1;
      return Promise.resolve(new Response('{}'));
    };
    const client = new MailSourceClient({
      resolvePeer: () => undefined,
      fetchImpl,
      now: () => NOW_MS,
    });
    const result = await client.listMailboxes();
    expect(result.paired).toBe(false);
    expect(result.sourceKey).toBe(INTERNAL_MAIL_SOURCE_KEY);
    expect(result.mailboxes).toEqual([]);
    expect(calls).toBe(0);
  });

  it('never shows another collector’s cached mailboxes after re-pairing', async () => {
    let token = 'first';
    const client = new MailSourceClient({
      resolvePeer: () => ({ url: 'https://mail.example', token }),
      fetchImpl: () =>
        Promise.resolve(
          token === 'first'
            ? Response.json({ ok: true, mailboxes: [mailbox('work')] })
            : new Response('offline', { status: 503 }),
        ),
    });
    expect((await client.listMailboxes()).mailboxes[0]?.id).toBe('work');
    token = 'second';
    expect((await client.listMailboxes()).mailboxes).toEqual([]);
  });

  it('fetches paired mailboxes with the peer token, caches and degrades to stale data', async () => {
    let fail = false;
    const requests: Array<{ url: string; authorization: string | null }> = [];
    const fetchImpl: FetchLike = (url, init) => {
      const requestUrl = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      requests.push({
        url: requestUrl,
        authorization: new Headers(init?.headers).get('authorization'),
      });
      if (fail) return Promise.resolve(new Response('down', { status: 503 }));
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, mailboxes: [mailbox('work')] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    };
    const client = new MailSourceClient({
      resolvePeer: (id) =>
        id === 'mail-collector'
          ? { url: 'http://collector.test:3100/', token: 'peer-token' }
          : undefined,
      fetchImpl,
      now: () => NOW_MS,
    });

    const fresh = await client.listMailboxes();
    expect(fresh.paired).toBe(true);
    expect(fresh.stale).toBe(false);
    expect(fresh.mailboxes.map((entry) => entry.id)).toEqual(['work']);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual({
      url: 'http://collector.test:3100/internal/v1/mailboxes',
      authorization: 'Bearer peer-token',
    });

    await client.listMailboxes();
    expect(requests).toHaveLength(1);

    fail = true;
    const stale = await client.listMailboxes({ force: true });
    expect(stale.stale).toBe(true);
    expect(stale.mailboxes.map((entry) => entry.id)).toEqual(['work']);
    expect(stale.error).toContain('503');
    expect(requests).toHaveLength(2);
  });
});
