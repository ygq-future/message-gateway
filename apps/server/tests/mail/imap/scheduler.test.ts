import { afterEach, describe, expect, it } from 'bun:test';
import { mailboxCursors, pushOutbox } from '../../../src/mail/db';
import type { MailUnreachableInfo } from '../../../src/mail/imap/scheduler';
import { setGlobalMailProxyUrl } from '../../../src/mail/proxy';
import type { MailCollectorRuntime } from '../../../src/mail/runtime';
import { createTestApp, createTestRuntime, loginAsAdmin } from '../testing';
import {
  ImapConnectionError,
  type ImapConnectConfig,
  type MailConnection,
} from '../../../src/mail/imap/types';

const runtimes: MailCollectorRuntime[] = [];
afterEach(async () => {
  while (runtimes.length) await runtimes.pop()?.close();
});

interface Session {
  config: ImapConnectConfig;
  selected: string;
  closed: boolean;
  confirmed: boolean;
  notify?: () => void;
  end?: (error: ImapConnectionError) => void;
}

async function harness() {
  let time = Date.UTC(2026, 11, 16);
  const sessions: Session[] = [];
  const counts = new Map<string, number>();
  const controls = {
    idle: true,
    connecting: undefined as Promise<void> | undefined,
    beforeSelect: undefined as ((username: string) => Promise<void>) | undefined,
    beforeFetch: undefined as (() => Promise<void>) | undefined,
    maxSockets: Infinity,
  };
  const monitoringEvents: Array<Record<string, unknown>> = [];
  const unreachableAlerts: MailUnreachableInfo[] = [];
  const reachableAccounts: string[] = [];
  const runtime = createTestRuntime({
    now: () => time,
    onMonitoringChange: (snapshot) => {
      monitoringEvents.push(snapshot);
    },
    onAccountUnreachable: (info) => {
      unreachableAlerts.push(info);
    },
    onAccountReachable: (accountId) => {
      reachableAccounts.push(accountId);
    },
    imapFactory: {
      connect(config): Promise<MailConnection> {
        if (sessions.filter((session) => !session.closed).length >= controls.maxSockets) {
          return Promise.reject(
            new ImapConnectionError('Connection quota exceeded', 'connection_failed'),
          );
        }
        const session: Session = { config, selected: '', closed: false, confirmed: false };
        sessions.push(session);
        const connection: MailConnection = {
          listFolders: () => Promise.resolve([]),
          async openFolder(path) {
            session.selected = path;
            await controls.beforeSelect?.(config.username);
            const exists = counts.get(path) ?? 0;
            return { path, uidValidity: 12, exists, uidNext: exists + 1 };
          },
          async fetchRange(folder, first, last) {
            await controls.beforeFetch?.();
            return Array.from({ length: last - first + 1 }, (_, index) => ({
              uid: first + index,
              source: Buffer.from(`Subject: ${folder} ${first + index}\r\n\r\nMailbox update`),
              size: null,
              internalDate: null,
            }));
          },
          get idling() {
            return session.confirmed && !session.closed;
          },
          watch(change, end) {
            if (!controls.idle) return false;
            session.notify = change;
            session.end = end;
            return true;
          },
          close() {
            session.closed = true;
            return Promise.resolve();
          },
        };
        return controls.connecting
          ? controls.connecting.then(() => connection)
          : Promise.resolve(connection);
      },
    },
  });
  runtimes.push(runtime);
  const app = createTestApp(runtime);
  const headers = { cookie: await loginAsAdmin(app), 'content-type': 'application/json' };
  const request = async (path: string, method: string, body?: object) => {
    const response = await app.request(`/api/${path}`, {
      method,
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(await response.text());
    return response;
  };
  const add = async (username = 'user', folders = ['INBOX']) => {
    const res = await request('accounts', 'POST', {
      providerPreset: 'custom',
      imapHost: 'mail.example.com',
      username,
      emailAddress: `${username}@example.com`,
      password: 'fixture-password',
      folders,
      pollIntervalSeconds: 60,
      firstSyncPolicy: 'future_only',
    });
    const { account } = (await res.json()) as { account: { id: string } };
    return account.id;
  };
  const active = (folder = 'INBOX') => {
    const session = sessions.find((s) => !s.closed && s.selected === folder && s.notify);
    if (!session?.notify || !session.end) throw new Error(`No live subscription for ${folder}`);
    return { notify: session.notify, end: session.end, session };
  };
  const monitoring = async () => {
    const response = await request('accounts', 'GET');
    return ((await response.json()) as { monitoring: Record<string, unknown> }).monitoring;
  };
  const outbox = () => runtime.db.db.select().from(pushOutbox).all();
  const cursors = () => runtime.db.db.select().from(mailboxCursors).all();
  const tick = async (ms = 0) => {
    time += ms;
    await runtime.scheduler.tick();
  };
  return {
    runtime,
    add,
    request,
    tick,
    counts,
    controls,
    sessions,
    active,
    outbox,
    cursors,
    monitoring,
    monitoringEvents,
    unreachableAlerts,
    reachableAccounts,
  };
}

describe('Automatic IMAP monitoring', () => {
  it('reports confirmed folders, removes lost listeners and never polls on status reads', async () => {
    const h = await harness();
    const id = await h.add('user', ['INBOX', 'Work', 'Other', 'Archive']);
    expect(await h.monitoring()).toEqual({});
    await h.tick();
    expect((await h.monitoring())[id]).toEqual({ mode: 'connecting' });
    h.active().session.confirmed = true;
    h.active('Work').session.confirmed = true;
    h.counts.set('INBOX', 1);
    expect((await h.monitoring())[id]).toEqual({
      mode: 'idle',
      folders: ['INBOX', 'Work'],
      total: 4,
    });
    h.active('Work').end(new ImapConnectionError('lost', 'connection_failed'));
    expect((await h.monitoring())[id]).toEqual({ mode: 'idle', folders: ['INBOX'], total: 4 });
    h.active().end(new ImapConnectionError('lost', 'connection_failed'));
    expect((await h.monitoring())[id]).toEqual({ mode: 'reconnecting' });
    expect(h.outbox()).toEqual([]);
    await h.tick(5_000);
    h.active().session.confirmed = true;
    expect((await h.monitoring())[id]).toEqual({ mode: 'idle', folders: ['INBOX'], total: 4 });
    await h.request(`accounts/${id}`, 'PATCH', { enabled: false });
    expect(await h.monitoring()).toEqual({});
  });

  it('distinguishes initial sync and authentication failures from polling', async () => {
    const h = await harness();
    const id = await h.add();
    const select = Promise.withResolvers<void>();
    h.controls.beforeSelect = () => select.promise;
    const syncing = h.tick();
    expect((await h.monitoring())[id]).toEqual({ mode: 'syncing' });
    select.reject(new ImapConnectionError('denied', 'auth_failed'));
    await syncing;
    expect((await h.monitoring())[id]).toEqual({ mode: 'error' });
  });

  it('fetches immediately, coalesces overlapping changes and serializes manual sync', async () => {
    const h = await harness();
    const id = await h.add();
    h.counts.set('INBOX', 3);
    await h.tick();
    expect(h.outbox()).toEqual([]);
    const { notify } = h.active();
    const fetching = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    h.controls.beforeFetch = () => {
      fetching.resolve();
      return release.promise;
    };
    h.counts.set('INBOX', 4);
    notify();
    await fetching.promise;
    h.counts.set('INBOX', 5);
    notify();
    notify();
    h.controls.maxSockets = 1;
    const manual = h.request(`accounts/${id}/poll`, 'POST', {});
    expect(h.sessions).toHaveLength(1);
    release.resolve();
    await Promise.all([manual, h.tick()]);
    expect(h.cursors()).toMatchObject([{ lastUid: 5 }]);
    expect(h.outbox()).toHaveLength(2);
    expect(h.sessions).toHaveLength(1);
    expect(h.sessions[0]).toBe(h.active().session);
  });

  it('catches up missed notifications on schedule even when other folders are active', async () => {
    const h = await harness();
    await h.add('user', ['A', 'B', 'C', 'INBOX']);
    await h.tick();
    expect(h.sessions.filter((s) => !s.closed).map((s) => s.selected)).toEqual(['INBOX', 'A', 'B']);
    await h.tick(50_000);
    h.counts.set('INBOX', 1);
    h.counts.set('C', 1);
    h.active().notify();
    await h.tick();
    expect(h.outbox()).toHaveLength(1);
    await h.tick(10_000);
    expect(h.outbox()).toHaveLength(2);
    expect(h.cursors().find((row) => row.folder === 'C')?.lastUid).toBe(1);
  });

  it('publishes a monitoring event when a mailbox becomes active', async () => {
    const h = await harness();
    await h.add();
    await h.tick();
    expect(h.monitoringEvents.length).toBeGreaterThan(0);
    expect(Object.values(h.monitoringEvents[0] ?? {})[0]).toMatchObject({ mode: 'connecting' });
  });

  it('polls on the configured interval when IDLE is absent or refused', async () => {
    const h = await harness();
    const id = await h.add();
    h.controls.idle = false;
    await h.tick();
    expect((await h.monitoring())[id]).toEqual({ mode: 'polling' });
    expect(h.sessions[0]?.closed).toBe(true);
    h.counts.set('INBOX', 1);
    await h.tick(59_999);
    expect(h.outbox()).toEqual([]);
    h.controls.idle = true;
    await h.tick(1);
    expect(h.outbox()).toHaveLength(1);
    h.active().end(new ImapConnectionError('IDLE refused', 'protocol_error'));
    expect((await h.monitoring())[id]).toEqual({ mode: 'polling' });
    h.counts.set('INBOX', 2);
    await h.tick(59_999);
    expect(h.sessions).toHaveLength(2);
    await h.tick(1);
    expect(h.outbox()).toHaveLength(2);
  });

  it('reconnects with backoff and recovers the gap from the saved UID', async () => {
    const h = await harness();
    await h.add();
    await h.tick();
    const first = h.active();
    first.end(new ImapConnectionError('disconnected', 'connection_failed'));
    first.notify();
    h.counts.set('INBOX', 1);
    await h.tick(4_999);
    expect(h.sessions).toHaveLength(1);
    await h.tick(1);
    expect(h.outbox()).toHaveLength(1);
    h.active().end(new ImapConnectionError('disconnected', 'connection_failed'));
    await h.tick(5_000);
    expect(h.sessions).toHaveLength(2);
    await h.tick(5_000);
    expect(h.sessions[2]).toBe(h.active().session);
    expect(h.outbox()).toHaveLength(1);
  });

  it('retries a transient connection failure at startup before the polling deadline', async () => {
    const h = await harness();
    h.controls.maxSockets = 0;
    await h.add();
    await h.tick();
    h.controls.maxSockets = 1;
    await h.tick(5_000);
    expect(h.active().session.selected).toBe('INBOX');
    expect(h.cursors()).toMatchObject([{ lastUid: 0 }]);
  });

  it('shares a limited socket with overflow folders and resumes inbox IDLE', async () => {
    const h = await harness();
    h.controls.maxSockets = 1;
    await h.add('user', ['INBOX', 'Work']);
    await h.tick();
    await h.tick(5_000);
    expect(
      h
        .cursors()
        .map((row) => row.folder)
        .sort(),
    ).toEqual(['INBOX', 'Work']);
    expect(h.sessions.filter((s) => !s.closed)).toEqual([h.active().session]);
    h.counts.set('INBOX', 1);
    h.active().notify();
    await h.tick();
    expect(h.outbox()).toHaveLength(1);
  });

  it('preserves the primary IDLE socket when an extra login fails', async () => {
    const h = await harness();
    h.controls.maxSockets = 2;
    await h.add('user', ['INBOX', 'Work', 'Archive']);
    await h.tick();
    const first = h.active();
    await h.tick(5_000);
    expect(h.active().session).toBe(first.session);
    expect(h.cursors()).toHaveLength(3);
  });

  it('closes a pending login completed after shutdown without establishing a cursor', async () => {
    const h = await harness();
    await h.add();
    const login = Promise.withResolvers<void>();
    h.controls.connecting = login.promise;
    const sync = h.tick();
    await Promise.resolve();
    const shutdown = h.runtime.scheduler.stop();
    login.resolve();
    await Promise.all([sync, shutdown]);
    expect(h.sessions[0]?.closed).toBe(true);
    expect(h.cursors()).toEqual([]);
  });

  it('keeps other accounts live during a slow SELECT and stops cleanly during a sync', async () => {
    const h = await harness();
    await h.add('slow');
    await h.add('fast');
    const delayed = Promise.withResolvers<void>();
    const fast = Promise.withResolvers<void>();
    h.controls.beforeSelect = (username) => {
      if (username === 'slow') return delayed.promise;
      fast.resolve();
      return Promise.resolve();
    };
    const tick = h.tick();
    await fast.promise;
    const shutdown = h.runtime.scheduler.stop();
    delayed.resolve();
    await Promise.all([tick, shutdown]);
    expect(h.sessions).toHaveLength(2);
    expect(h.sessions.every((session) => session.closed)).toBe(true);
    expect(h.cursors()).toEqual([]);
  });

  it('alerts once when reconnect backoff is exhausted and clears after recovery', async () => {
    const h = await harness();
    h.controls.maxSockets = 0;
    const id = await h.add();
    await h.tick();
    expect((await h.monitoring())[id]).toEqual({ mode: 'reconnecting' });
    for (const wait of [5_000, 10_000, 20_000, 40_000, 80_000]) {
      await h.tick(wait);
      expect(h.unreachableAlerts).toHaveLength(0);
    }
    await h.tick(160_000);
    expect(h.unreachableAlerts).toEqual([
      {
        accountId: id,
        reason: 'backoff_exhausted',
        error: 'Connection quota exceeded',
        failingSinceMs: Date.UTC(2026, 11, 16),
      },
    ]);
    await h.tick(300_000);
    expect(h.unreachableAlerts).toHaveLength(1);
    h.controls.maxSockets = 1;
    await h.tick(300_000);
    expect(h.reachableAccounts).toEqual([id]);
    h.active().session.confirmed = true;
    expect((await h.monitoring())[id]).toEqual({
      mode: 'idle',
      folders: ['INBOX'],
      total: 1,
    });
  });

  it('alerts when a non-IDLE account stays failing for five minutes', async () => {
    const h = await harness();
    h.controls.idle = false;
    const id = await h.add();
    await h.tick();
    expect((await h.monitoring())[id]).toEqual({ mode: 'polling' });
    h.controls.beforeSelect = () =>
      Promise.reject(new ImapConnectionError('select denied', 'auth_failed'));
    await h.tick(60_000);
    expect(h.unreachableAlerts).toHaveLength(0);
    await h.tick(299_999);
    expect(h.unreachableAlerts).toHaveLength(0);
    await h.tick(1);
    expect(h.unreachableAlerts).toEqual([
      {
        accountId: id,
        reason: 'polling_timeout',
        error: 'select denied',
        failingSinceMs: Date.UTC(2026, 11, 16) + 60_000,
      },
    ]);
  });

  it('replaces subscriptions on proxy edits and ignores stale events after disable or deletion', async () => {
    const h = await harness();
    const id = await h.add();
    await h.tick();
    const first = h.active();
    setGlobalMailProxyUrl(h.runtime.db, 'http://127.0.0.1:8888');
    h.runtime.scheduler.refresh();
    await h.tick();
    expect(first.session.closed).toBe(true);
    expect(h.active().session.config.proxyUrl).toBe('http://127.0.0.1:8888');
    await h.request(`accounts/${id}`, 'PATCH', { enabled: false });
    first.notify();
    await h.tick();
    expect(h.sessions.every((s) => s.closed)).toBe(true);
    await h.request(`accounts/${id}`, 'PATCH', { enabled: true, proxyMode: 'direct' });
    await h.tick();
    const last = h.active();
    expect(last.session.config.proxyUrl).toBeNull();
    await h.request(`accounts/${id}`, 'DELETE');
    last.notify();
    await h.tick();
    expect(last.session.closed).toBe(true);
    expect(h.outbox()).toEqual([]);
  });
});
