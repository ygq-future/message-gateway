import { afterEach, expect, it } from 'bun:test';
import type { CanonicalEvent, MailDedupSettings } from '@mg/shared';
import { eventAudits, mailBodyClaims } from '../../src/db';
import {
  adminCookieHeader,
  createTestAdminApp,
  createTestRuntime,
  TEST_INTERNAL_TOKEN,
} from '../testing';
import type { WebhookHubRuntime } from '../../src/runtime';
import { runAuditRetentionPass } from '../../src/audit/retention';

const settingsPath = '/api/settings/mail-dedup';
const defaults: MailDedupSettings = {
  enabled: true,
  windowMinutes: 30,
  scope: 'all',
  mode: 'normalized',
  groups: [],
  stripForwardHeaders: true,
  logDuplicates: true,
};
const hashes = {
  exact: 'a'.repeat(64),
  normalized: 'b'.repeat(64),
  normalizedUnquoted: 'c'.repeat(64),
};
const runtimes: WebhookHubRuntime[] = [];
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.close();
});

function setup(onEvent?: (event: CanonicalEvent) => Promise<void>) {
  let now = Date.parse('2026-12-14T12:00:00');
  const delivered: CanonicalEvent[] = [];
  const runtime = createTestRuntime({
    now: () => now,
    onEvent: (event) => {
      delivered.push(event);
      return onEvent?.(event) ?? Promise.resolve();
    },
  });
  runtimes.push(runtime);
  const app = createTestAdminApp(runtime);
  const admin = (method = 'GET', settings?: Partial<MailDedupSettings>) =>
    app.request(settingsPath + (method === 'DELETE' ? '/records' : ''), {
      method,
      headers: { cookie: adminCookieHeader(now), 'content-type': 'application/json' },
      body: settings ? JSON.stringify({ ...defaults, ...settings }) : undefined,
    });
  const send = async (
    id: string,
    accountId: string,
    bodyHashes: unknown = hashes,
    generation = 0,
  ) => {
    const stamp = new Date(now).toISOString();
    const result = await runtime.ingestMailEvent({
      rawBody: JSON.stringify({
        schemaVersion: 1,
        eventId: id,
        idempotencyKey: `mail-${id}`,
        sourceKey: `source-${accountId}`,
        sourceType: 'email',
        title: `different title ${id}`,
        receivedAt: stamp,
        occurredAt: stamp,
        sender: {},
        content: 'private truncated preview',
        metadata: { accountId, bodyHashes },
      }),
      contentType: 'application/json',
      headers: {
        authorization: `Bearer ${TEST_INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      generation,
    });
    return result.status;
  };
  return { runtime, delivered, admin, send, advance: (ms: number) => (now += ms) };
}

it('skips the pipeline for forwarded mail, counts it and clears fingerprints independently from audits', async () => {
  const { runtime, admin, send, delivered } = setup();
  expect(await (await admin()).json()).toMatchObject({ settings: defaults, todayCount: 0 });
  expect(await send('first', 'a')).toBe(202);
  expect(
    await send('copy', 'b', { ...hashes, exact: 'd'.repeat(64), normalized: 'e'.repeat(64) }),
  ).toBe(200);
  expect(delivered.map((e) => e.eventId)).toEqual(['first']);
  expect(delivered[0]?.metadata).not.toHaveProperty('bodyHashes');
  const rows = runtime.db.db.select().from(eventAudits).all();
  expect(rows).toMatchObject([{ eventId: 'copy', status: 'deduplicated', rawPayloadEnc: null }]);
  expect(JSON.stringify(rows)).toContain('first');
  expect(JSON.stringify(rows)).not.toContain('private truncated preview');
  expect(await (await admin('DELETE')).json()).toMatchObject({ todayCount: 1 });
  expect(await send('after', 'b')).toBe(202);
  expect(runtime.db.db.select().from(eventAudits).all()).toHaveLength(1);
});

it('respects an explicit opt-out from cross-mailbox deduplication', async () => {
  const { admin, send } = setup();
  expect((await admin('PUT', { enabled: false })).status).toBe(200);
  expect(await send('original', 'a')).toBe(202);
  expect(await send('forward', 'b')).toBe(202);
});

it('allows a deliberate replay while suppressing other copies inside the original window', async () => {
  const { admin, send, delivered } = setup();
  expect((await admin('PUT', {})).status).toBe(200);
  expect(await send('first', 'a')).toBe(202);
  expect(await send('first', 'a', hashes, 1)).toBe(202);
  expect(await send('first', 'a', hashes, 1)).toBe(200);
  expect(await send('second', 'b')).toBe(200);
  expect(delivered.map((event) => event.eventId)).toEqual(['first', 'first']);
  expect(await (await admin()).json()).toMatchObject({ todayCount: 1 });
});

it('honours groups, bypasses ungrouped accounts and rejects ambiguous membership', async () => {
  const { admin, send } = setup();
  const group = { name: 'Personal', accountIds: ['a', 'b'] };
  expect(
    (
      await admin('PUT', {
        scope: 'groups',
        groups: [group, { name: 'Other', accountIds: ['b', 'c'] }],
      })
    ).status,
  ).toBe(400);
  expect((await admin('PUT', { scope: 'groups', groups: [group] })).status).toBe(200);
  expect(await send('a1', 'a')).toBe(202);
  expect(await send('b1', 'b')).toBe(200);
  expect(await send('c1', 'c')).toBe(202);
  expect(await send('c2', 'c')).toBe(202);
  await admin('PUT', { scope: 'account' });
  expect(await send('a2', 'a')).toBe(202);
  expect(await send('b2', 'b')).toBe(202);
  expect(await send('b3', 'b')).toBe(200);
});

it('uses full-body digests, honours exact and unquoted rules and expires the fixed window', async () => {
  const { runtime, admin, send, advance } = setup();
  await admin('PUT', { mode: 'exact', stripForwardHeaders: false });
  expect(await send('original', 'a')).toBe(202);
  expect(await send('different', 'b', { ...hashes, exact: 'f'.repeat(64) })).toBe(202);
  await admin('PUT', { stripForwardHeaders: true, windowMinutes: 1, logDuplicates: false });
  expect(await send('unquoted', 'a')).toBe(202);
  expect(await send('empty', 'b', {})).toBe(202);
  expect(await send('legacy', 'b', null)).toBe(202);
  advance(59000);
  expect(await send('forward', 'b', { ...hashes, normalized: 'f'.repeat(64) })).toBe(200);
  expect(await (await admin()).json()).toMatchObject({ todayCount: 1 });
  expect(runtime.db.db.select().from(eventAudits).all()).toHaveLength(0);
  advance(1000);
  expect(await send('later', 'b')).toBe(202);
  runAuditRetentionPass(runtime.db, advance(86400000));
  expect(runtime.db.db.select().from(mailBodyClaims).all()).toHaveLength(0);
  expect(await (await admin()).json()).toMatchObject({ todayCount: 0 });
});

it('keeps a simultaneous copy eligible when the first pipeline attempt fails', async () => {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const { admin, send } = setup(async (e) => {
    if (e.eventId === 'first') {
      started.resolve();
      await finish.promise;
      throw new Error('offline');
    }
  });
  await admin('PUT', {});
  const first = send('first', 'a');
  await started.promise;
  const next = send('second', 'b');
  finish.resolve();
  expect(await first).toBe(500);
  expect(await next).toBe(202);
  expect(await send('first', 'a')).toBe(200);
});
