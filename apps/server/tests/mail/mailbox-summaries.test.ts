import { afterEach, describe, expect, it } from 'bun:test';
import { INTERNAL_MAIL_SOURCE_KEY, mailboxListResponseSchema } from '@mg/shared';
import { mailAccounts } from '../../src/mail/db';
import type { MailCollectorRuntime } from '../../src/mail/runtime';
import { createTestApp, createTestRuntime } from './testing';
import { listMailboxSummaries } from '../../src/mail/mailbox-summaries';

const runtimes: MailCollectorRuntime[] = [];
const NOW_ISO = '2026-12-12T02:00:00.000Z';

afterEach(async () => {
  while (runtimes.length > 0) {
    const runtime = runtimes.pop();
    if (runtime) await runtime.close();
  }
});

function seedMailbox(runtime: MailCollectorRuntime, id: string, email: string) {
  runtime.db.db
    .insert(mailAccounts)
    .values({
      id,
      name: email.split('@')[0] ?? id,
      providerPreset: 'custom',
      emailAddress: email,
      imapHost: 'imap.example.test',
      imapPort: 993,
      imapSecure: true,
      username: email,
      secretEnc: 'encrypted-placeholder',
      authType: 'password',
      oauthConfigEnc: null,
      hubSourceKey: INTERNAL_MAIL_SOURCE_KEY,
      foldersJson: JSON.stringify(['INBOX', 'Alerts']),
      pollIntervalSeconds: 300,
      firstSyncPolicy: 'future_only',
      latestN: 10,
      bodyMaxChars: 8000,
      enabled: true,
      lastPolledAt: NOW_ISO,
      lastPollStatus: 'success',
      lastError: null,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    })
    .run();
}

describe('mail-collector in-process mailbox discovery', () => {
  it('returns read-only mailbox summaries without secrets and keeps internal HTTP closed', async () => {
    const runtime = createTestRuntime();
    runtimes.push(runtime);
    seedMailbox(runtime, 'mailbox-work', 'work@example.test');
    const app = createTestApp(runtime);

    const summaries = listMailboxSummaries(runtime.db);
    const payload = mailboxListResponseSchema.parse({ ok: true, mailboxes: summaries });
    expect(payload.mailboxes).toHaveLength(1);
    expect(payload.mailboxes[0]).toMatchObject({
      id: 'mailbox-work',
      emailAddress: 'work@example.test',
      folders: ['INBOX', 'Alerts'],
      enabled: true,
      lastPollStatus: 'success',
    });
    expect(JSON.stringify(payload)).not.toContain('secretEnc');

    for (const path of ['/internal/v1/mailboxes', '/api/mailboxes']) {
      const res = await app.request(path);
      expect(res.status).toBe(404);
    }
  });
});
