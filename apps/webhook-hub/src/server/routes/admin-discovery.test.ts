import { describe, expect, it } from 'bun:test';
import type { FetchLike } from '../ai/types';
import { getInternalMailRetention, setInternalMailRetention } from '../settings';
import {
  adminCookieHeader,
  createTestAdminApp,
  createTestRuntime,
  TEST_INTERNAL_TOKEN,
} from '../testing';

const NOW_MS = 1_700_000_000_000;

function adminHeaders(): Record<string, string> {
  return {
    'content-type': 'application/json',
    cookie: adminCookieHeader(NOW_MS),
  };
}

function mailbox(id: string) {
  return {
    id,
    name: 'Work',
    emailAddress: 'work@example.test',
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

describe('internal source discovery API', () => {
  it('discovers paired mailboxes as read-only sources', async () => {
    const requests: Array<{ url: string; authorization: string | null }> = [];
    const fetchImpl: FetchLike = (url, init) => {
      requests.push({
        url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
        authorization: new Headers(init?.headers).get('authorization'),
      });
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, mailboxes: [mailbox('work')] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    };
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      fetchImpl,
      resolvePeer: (id) =>
        id === 'mail-collector'
          ? { url: 'http://collector.test', token: 'collector-token' }
          : undefined,
    });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/discovery/mailboxes', { headers: adminHeaders() });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as {
        ok: true;
        paired: boolean;
        sourceKey: string;
        mailboxes: Array<{ id: string }>;
      };
      expect(payload.paired).toBe(true);
      expect(payload.sourceKey).toBe('mail-collector');
      expect(payload.mailboxes.map((entry) => entry.id)).toEqual(['work']);
      expect(requests[0]?.authorization).toBe('Bearer collector-token');
    } finally {
      runtime.close();
    }
  });

  it('exposes isolated internal mail retention and gateway pairing in settings', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      resolvePeer: (id) =>
        id === 'chat-gateway'
          ? { url: 'http://gateway.test:3200', token: TEST_INTERNAL_TOKEN }
          : undefined,
    });
    try {
      setInternalMailRetention(
        runtime.db,
        { retainRawPayload: true, rawRetentionDays: 14 },
        NOW_MS,
      );
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/settings', { headers: adminHeaders() });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as {
        gatewayPaired: boolean;
        gatewayBaseUrl: string;
        internalMailRetention: { retainRawPayload: boolean; rawRetentionDays: number };
      };
      expect(payload.gatewayPaired).toBe(true);
      expect(payload.gatewayBaseUrl).toBe('http://gateway.test:3200');
      expect(payload.internalMailRetention).toEqual({
        retainRawPayload: true,
        rawRetentionDays: 14,
      });
      expect(getInternalMailRetention(runtime.db).rawRetentionDays).toBe(14);
    } finally {
      runtime.close();
    }
  });

  it('rejects creating an external source with the removed mail adapter', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/sources', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          key: 'legacy-mail',
          name: 'Legacy mail',
          auth: { type: 'none' },
          trustedInternal: true,
          adapter: { type: 'mail_collector' },
        }),
      });
      expect(res.status).toBe(400);
    } finally {
      runtime.close();
    }
  });
});
