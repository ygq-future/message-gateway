import { describe, expect, it } from 'bun:test';
import { INTERNAL_MAIL_SOURCE_KEY } from '@mg/shared';
import { getMessageRetentionDays, setMessageRetentionDays } from '../../src/settings';
import {
  adminCookieHeader,
  createFakeMailSourcePort,
  createTestAdminApp,
  createTestRuntime,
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
    const forceCalls: Array<boolean | undefined> = [];
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      mailSources: createFakeMailSourcePort({
        listMailboxes: (options) => {
          forceCalls.push(options?.force);
          return Promise.resolve({
            sourceKey: INTERNAL_MAIL_SOURCE_KEY,
            mailboxes: [mailbox('work')],
            fetchedAt: NOW_MS,
          });
        },
      }),
    });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/discovery/mailboxes?refresh=1', {
        headers: adminHeaders(),
      });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as {
        ok: true;
        sourceKey: string;
        mailboxes: Array<{ id: string }>;
      };
      expect(payload.sourceKey).toBe('mail-collector');
      expect(payload.mailboxes.map((entry) => entry.id)).toEqual(['work']);
      expect(forceCalls).toEqual([true]);
    } finally {
      runtime.close();
    }
  });

  it('exposes unified message retention without legacy internal mail retention fields', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      setMessageRetentionDays(runtime.db, 90, NOW_MS);
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/settings', { headers: adminHeaders() });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as { messageRetentionDays: number };
      expect(payload.messageRetentionDays).toBe(90);
      expect(payload).not.toHaveProperty('internalMailRetention');
      expect(payload).not.toHaveProperty('auditRetentionDays');
      expect(payload).not.toHaveProperty('gatewayBaseUrl');
      expect(payload).not.toHaveProperty('gatewayPaired');
      expect(getMessageRetentionDays(runtime.db)).toBe(90);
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
