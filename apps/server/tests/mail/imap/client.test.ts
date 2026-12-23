import { describe, expect, it } from 'bun:test';
import net from 'node:net';
import { AuthenticationFailure } from 'imapflow';
import { createImapConnectionFactory, toImapConnectionError } from '../../../src/mail/imap/client';
import { ImapConnectionError } from '../../../src/mail/imap/types';

function commandFailed(responseText: string, extra?: Record<string, unknown>): Error {
  return Object.assign(new Error('Command failed'), {
    responseStatus: 'NO',
    responseText,
    ...extra,
  });
}

describe('IMAP connection diagnostics', () => {
  it('surfaces the Gmail login rejection instead of the generic "Command failed"', () => {
    const mapped = toImapConnectionError(
      commandFailed('[AUTHENTICATIONFAILED] Invalid credentials (Failure)'),
    );
    expect(mapped.code).toBe('auth_failed');
    expect(mapped.message).toContain('Invalid credentials');
    expect(mapped.message).not.toContain('Command failed');
  });

  it('classifies the Gmail app-password alert as an auth failure', () => {
    const mapped = toImapConnectionError(
      commandFailed(
        '[ALERT] Application-specific password required. Learn more at https://support.google.com/mail/?p=AppPassword',
      ),
    );
    expect(mapped.code).toBe('auth_failed');
    expect(mapped.message).toContain('Application-specific password required');
  });

  it('keeps ImapFlow AuthenticationFailure and TLS errors in their code buckets', () => {
    expect(toImapConnectionError(new AuthenticationFailure('Authentication failed')).code).toBe(
      'auth_failed',
    );
    expect(
      toImapConnectionError(
        Object.assign(new Error('self signed certificate'), {
          code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
        }),
      ).code,
    ).toBe('tls_error');
    expect(
      toImapConnectionError(Object.assign(new Error('bad cert'), { tlsFailed: true })).code,
    ).toBe('tls_error');
  });

  it('classifies timeouts and refused connections', () => {
    expect(
      toImapConnectionError(Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }))
        .code,
    ).toBe('timeout');
    expect(
      toImapConnectionError(new Error('Failed to establish connection in required time')).code,
    ).toBe('timeout');
    expect(
      toImapConnectionError(
        Object.assign(new Error('Failed to establish connection in required time'), {
          code: 'CONNECT_TIMEOUT',
        }),
      ).code,
    ).toBe('timeout');
    expect(
      toImapConnectionError(
        Object.assign(new Error('Failed to receive greeting from server in required time'), {
          code: 'GREETING_TIMEOUT',
        }),
      ).code,
    ).toBe('timeout');
    expect(
      toImapConnectionError(
        Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      ).code,
    ).toBe('connection_failed');
  });

  it('classifies proxy negotiation failures and redacts proxy credentials', () => {
    const mapped = toImapConnectionError(
      Object.assign(
        new Error('Failed to setup proxy connection http://user:pass@proxy.example:8080'),
        { code: 'EPROXY' },
      ),
    );
    expect(mapped.code).toBe('proxy_error');
    expect(mapped.message).not.toContain('pass');
    expect(mapped.message).toContain('http://***@proxy.example:8080');
  });

  it('never copies command echoes that can contain encoded credentials', () => {
    const mapped = toImapConnectionError(
      commandFailed('[AUTHENTICATIONFAILED] Invalid credentials', {
        executedCommand: 'A1 LOGIN user mail-secret',
      }),
    );
    expect(mapped.message).not.toContain('mail-secret');
  });

  it('survives hostile error objects with throwing getters', () => {
    const hostile = new Error('Command failed');
    Object.defineProperty(hostile, 'responseText', {
      get() {
        throw new Error('boom');
      },
    });
    expect(toImapConnectionError(hostile).code).toBe('connection_failed');
  });

  it('keeps a non-generic message alongside the server response', () => {
    const mapped = toImapConnectionError(
      Object.assign(new Error('Socket closed'), { responseText: 'BAD protocol mismatch' }),
    );
    expect(mapped.message).toBe('Socket closed: BAD protocol mismatch');
  });
});

function listen(server: net.Server): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address === 'object') resolve(address.port);
    else reject(new Error('Test server did not expose a port'));
  });
  return promise;
}

function closeServer(server: net.Server): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  server.close(() => resolve());
  return promise;
}

function trackSockets(server: net.Server): Set<net.Socket> {
  const sockets = new Set<net.Socket>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  return sockets;
}

/** Minimal IMAP greeting/LOGIN server; enough for ImapFlow.connect() to resolve. */
function startFakeImapServer(): net.Server {
  return net.createServer((socket) => {
    socket.setEncoding('utf8');
    socket.write('* OK [CAPABILITY IMAP4rev1] fake IMAP ready\r\n');
    let buffer = '';
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let end = buffer.indexOf('\r\n');
      while (end >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const match = /^(\S+)\s+(\S+)/.exec(line);
        const tag = match?.[1];
        const verb = match?.[2]?.toUpperCase();
        if (tag && verb) {
          if (verb === 'CAPABILITY') {
            socket.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK CAPABILITY completed\r\n`);
          } else if (verb === 'LOGOUT') {
            socket.write(`* BYE logging out\r\n${tag} OK LOGOUT completed\r\n`);
            socket.end();
          } else {
            socket.write(`${tag} OK ${verb} completed\r\n`);
          }
        }
        end = buffer.indexOf('\r\n');
      }
    });
  });
}

/** HTTP CONNECT proxy that records the requested authority and tunnels bytes to it. */
function startConnectProxy(onTarget: (target: string) => void): net.Server {
  return net.createServer((client) => {
    let buffer = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      client.off('data', onData);
      const header = buffer.subarray(0, headerEnd).toString('utf8');
      const rest = buffer.subarray(headerEnd + 4);
      const match = /^CONNECT\s+(\S+)\s+HTTP\/1\.[01]/i.exec(header);
      const authority = match?.[1];
      if (!authority) {
        client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
      }
      onTarget(authority);
      const separator = authority.lastIndexOf(':');
      const host = authority.slice(0, separator);
      const port = Number(authority.slice(separator + 1));
      const upstream = net.connect(port, host, () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (rest.length > 0) upstream.write(rest);
        client.pipe(upstream);
        upstream.pipe(client);
      });
      upstream.on('error', () => client.destroy());
      client.on('error', () => upstream.destroy());
    };
    client.on('data', onData);
  });
}

describe('IMAP proxy forwarding', () => {
  it('opens the IMAP session through a configured HTTP CONNECT proxy', async () => {
    const imapServer = startFakeImapServer();
    const targets: string[] = [];
    const proxyServer = startConnectProxy((target) => targets.push(target));
    const imapSockets = trackSockets(imapServer);
    const proxySockets = trackSockets(proxyServer);
    const imapPort = await listen(imapServer);
    const proxyPort = await listen(proxyServer);

    const factory = createImapConnectionFactory({
      connectionTimeoutMs: 2_000,
      socketTimeoutMs: 2_000,
    });
    try {
      const connection = await factory.connect({
        host: '127.0.0.1',
        port: imapPort,
        secure: false,
        username: 'user',
        password: 'pass',
        proxyUrl: `http://127.0.0.1:${proxyPort}`,
      });
      await connection.close();
      expect(targets).toContain(`127.0.0.1:${imapPort}`);
    } finally {
      for (const socket of proxySockets) socket.destroy();
      for (const socket of imapSockets) socket.destroy();
      proxyServer.close();
      imapServer.close();
    }
  }, 10_000);

  it('fails closed instead of connecting directly when the proxy is unreachable', async () => {
    const imapServer = startFakeImapServer();
    const imapSockets = trackSockets(imapServer);
    const imapPort = await listen(imapServer);
    const closedServer = net.createServer();
    const proxyPort = await listen(closedServer);
    await closeServer(closedServer);

    const factory = createImapConnectionFactory({
      connectionTimeoutMs: 1_000,
      socketTimeoutMs: 1_000,
    });
    try {
      const failure = await factory
        .connect({
          host: '127.0.0.1',
          port: imapPort,
          secure: false,
          username: 'user',
          password: 'pass',
          proxyUrl: `http://127.0.0.1:${proxyPort}`,
        })
        .catch((err: unknown) => err);
      expect(failure).toBeInstanceOf(ImapConnectionError);
      expect((failure as ImapConnectionError).code).toBe('proxy_error');
      expect(imapSockets.size).toBe(0);
    } finally {
      for (const socket of imapSockets) socket.destroy();
      await closeServer(imapServer);
    }
  }, 10_000);
});

interface FakeGmailImapServer {
  server: net.Server;
  commands: string[];
}

const GMAIL_STATUS_RESPONSES: Record<string, string> = {
  INBOX: '* STATUS "INBOX" (MESSAGES 5 UIDNEXT 6 UIDVALIDITY 7)',
  '[Gmail]/Sent Mail': '* STATUS "[Gmail]/Sent Mail" (MESSAGES 2 UIDNEXT 3 UIDVALIDITY 7)',
  '[Gmail]/All Mail': '* STATUS "[Gmail]/All Mail" (MESSAGES 10 UIDNEXT 11 UIDVALIDITY 7)',
};

function unquoteImapString(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\(.)/g, '$1');
  }
  return value;
}

function readCommandPath(rest: string): string {
  const match = /^("(?:[^"\\]|\\.)*"|\S+)/.exec(rest);
  return match ? unquoteImapString(match[1] ?? '') : '';
}

/**
 * Minimal Gmail-shaped IMAP server: `[Gmail]` is listed as a `\Noselect` virtual parent
 * whose STATUS/SELECT is rejected exactly like Gmail's `Unknown Mailbox: [Gmail] (Failure)`.
 */
function startGmailLikeImapServer(options?: {
  failStatusFor?: string;
  idle?: 'accept' | 'refuse' | 'early';
  onIdleCommand?: () => void;
}): FakeGmailImapServer {
  const commands: string[] = [];
  const capabilities = options?.idle ? 'IMAP4rev1 IDLE' : 'IMAP4rev1';
  const server = net.createServer((socket) => {
    let idleTag = '';
    let count = 0;
    socket.setEncoding('utf8');
    socket.write(`* OK [CAPABILITY ${capabilities}] fake Gmail IMAP ready\r\n`);
    let buffer = '';
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let end = buffer.indexOf('\r\n');
      while (end >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        commands.push(line);
        if (line === 'DONE' && idleTag) {
          socket.write(`${idleTag} OK IDLE completed\r\n`);
          idleTag = '';
        }
        const match = /^(\S+)\s+(\S+)(?:\s+(.*))?$/.exec(line);
        const tag = match?.[1];
        const verb = match?.[2]?.toUpperCase();
        const rest = match?.[3] ?? '';
        if (tag && verb) {
          if (verb === 'CAPABILITY') {
            socket.write(`* CAPABILITY ${capabilities}\r\n${tag} OK CAPABILITY completed\r\n`);
          } else if (verb === 'UID' && options?.idle === 'accept') {
            socket.write(`${tag} OK FETCH completed\r\n`);
          } else if (verb === 'UID' && options?.idle === 'early') {
            socket.write(`* ${++count} EXISTS\r\n${tag} OK FETCH completed\r\n`);
          } else if (verb === 'IDLE') {
            options?.onIdleCommand?.();
            if (options?.idle === 'early') {
              idleTag = tag;
              socket.write('+ idling\r\n');
            } else if (options?.idle === 'accept') {
              idleTag = tag;
              socket.write(`+ idling\r\n* ${++count} EXISTS\r\n`);
            } else {
              socket.write(`${tag} NO IDLE unavailable\r\n`);
            }
          } else if (verb === 'LOGIN') {
            socket.write(`${tag} OK LOGIN completed\r\n`);
          } else if (verb === 'LIST') {
            if (/^""\s+""$/.test(rest.trim())) {
              // Namespace discovery: root name only, no mailboxes.
              socket.write('* LIST (\\Noselect) "/" ""\r\n');
            } else {
              socket.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n');
              socket.write('* LIST (\\Noselect \\HasChildren) "/" "[Gmail]"\r\n');
              socket.write('* LIST (\\HasNoChildren \\Sent) "/" "[Gmail]/Sent Mail"\r\n');
              socket.write('* LIST (\\HasNoChildren \\All) "/" "[Gmail]/All Mail"\r\n');
            }
            socket.write(`${tag} OK LIST completed\r\n`);
          } else if (verb === 'LSUB') {
            socket.write('* LSUB () "/" "INBOX"\r\n');
            socket.write('* LSUB () "/" "[Gmail]/Sent Mail"\r\n');
            socket.write('* LSUB () "/" "[Gmail]/All Mail"\r\n');
            socket.write(`${tag} OK LSUB completed\r\n`);
          } else if (verb === 'STATUS') {
            const path = readCommandPath(rest);
            if (path === '[Gmail]') {
              socket.write(`${tag} NO [NONEXISTENT] Unknown Mailbox: [Gmail] (Failure)\r\n`);
            } else if (options?.failStatusFor === path) {
              socket.write(`${tag} NO [SERVERBUG] Mailbox is locked (Failure)\r\n`);
            } else {
              const response = GMAIL_STATUS_RESPONSES[path];
              if (response) socket.write(`${response}\r\n`);
              socket.write(`${tag} OK STATUS completed\r\n`);
            }
          } else if (verb === 'SELECT' || verb === 'EXAMINE') {
            const path = readCommandPath(rest);
            if (path === '[Gmail]') {
              socket.write(`${tag} NO [NONEXISTENT] Unknown Mailbox: [Gmail] (Failure)\r\n`);
            } else if (options?.failStatusFor === path) {
              socket.write(`${tag} NO [SERVERBUG] Mailbox is locked (Failure)\r\n`);
            } else {
              socket.write(
                `* ${count} EXISTS\r\n* OK [UIDNEXT ${count + 1}] next\r\n* OK [UIDVALIDITY 7] valid\r\n${tag} OK SELECT completed\r\n`,
              );
            }
          } else if (verb === 'LOGOUT') {
            socket.write(`* BYE logging out\r\n${tag} OK LOGOUT completed\r\n`);
            socket.end();
          } else {
            socket.write(`${tag} OK ${verb} completed\r\n`);
          }
        }
        end = buffer.indexOf('\r\n');
      }
    });
  });
  return { server, commands };
}

describe('IMAP IDLE transport', () => {
  for (const idle of ['accept', 'refuse', 'early', undefined] as const) {
    it(`handles ${idle ?? 'missing'} IDLE capability on a selected mailbox`, async () => {
      const onWire = Promise.withResolvers<void>();
      const { server, commands } = startGmailLikeImapServer({
        idle,
        onIdleCommand: onWire.resolve,
      });
      const sockets = trackSockets(server);
      const port = await listen(server);
      try {
        const connection = await createImapConnectionFactory({ socketTimeoutMs: 2000 }).connect({
          host: '127.0.0.1',
          port,
          secure: false,
          username: 'user',
          password: 'pass',
          proxyUrl: null,
        });
        try {
          expect((await connection.openFolder('INBOX')).uidNext).toBe(1);
          if (idle === 'early') await connection.fetchRange('INBOX', 1, 1);
          let change = Promise.withResolvers<void>();
          const ended = Promise.withResolvers<ImapConnectionError>();
          const watching = connection.watch?.(() => change.resolve(), ended.resolve);
          expect(watching).toBe(Boolean(idle));
          if (idle) await onWire.promise;
          expect(connection.idling).toBe(false);
          if (idle === 'accept') {
            await change.promise;
            expect(connection.idling).toBe(true);
            change = Promise.withResolvers<void>();
            expect((await connection.openFolder('INBOX')).uidNext).toBe(2);
            await change.promise;
            expect(connection.idling).toBe(true);
            expect(commands.filter((line) => line.endsWith(' IDLE'))).toHaveLength(2);
            change = Promise.withResolvers<void>();
            await connection.fetchRange('INBOX', 1, 1);
            await change.promise;
            expect(connection.idling).toBe(true);
            expect(commands).toContain('DONE');
            for (const socket of sockets) socket.destroy();
            expect((await ended.promise).code).toBe('connection_failed');
            expect(connection.idling).toBe(false);
          } else if (idle === 'early') {
            await change.promise;
            expect((await connection.openFolder('INBOX')).uidNext).toBe(2);
          } else if (idle === 'refuse') {
            expect((await ended.promise).code).toBe('protocol_error');
            expect(connection.idling).toBe(false);
          } else {
            expect(commands.some((line) => line.endsWith(' IDLE'))).toBe(false);
          }
        } finally {
          await connection.close();
        }
      } finally {
        for (const socket of sockets) socket.destroy();
        await closeServer(server);
      }
    });
  }
});

describe('IMAP folder listing selectability', () => {
  it('skips the nonselectable Gmail virtual parent and keeps its selectable children', async () => {
    const { server, commands } = startGmailLikeImapServer();
    const sockets = trackSockets(server);
    const port = await listen(server);
    const factory = createImapConnectionFactory({
      connectionTimeoutMs: 2_000,
      socketTimeoutMs: 2_000,
    });
    try {
      const connection = await factory.connect({
        host: '127.0.0.1',
        port,
        secure: false,
        username: 'user',
        password: 'pass',
        proxyUrl: null,
      });
      const folders = await connection.listFolders();
      await connection.close();

      expect(folders.map((folder) => folder.path).sort()).toEqual([
        'INBOX',
        '[Gmail]/All Mail',
        '[Gmail]/Sent Mail',
      ]);
      expect(folders.find((folder) => folder.path === 'INBOX')).toMatchObject({
        exists: 5,
        uidNext: 6,
        uidValidity: 7,
        delimiter: '/',
        specialUse: '\\Inbox',
      });
      expect(folders.find((folder) => folder.path === '[Gmail]/Sent Mail')).toMatchObject({
        exists: 2,
        uidNext: 3,
        uidValidity: 7,
        specialUse: '\\Sent',
      });
      expect(folders.find((folder) => folder.path === '[Gmail]/All Mail')).toMatchObject({
        exists: 10,
        uidNext: 11,
        uidValidity: 7,
        specialUse: null,
      });

      const touchedVirtualParent = commands.some((line) =>
        /\b(?:STATUS|SELECT|EXAMINE)\s+"?\[Gmail\]"(?=[\s"]|$)/i.test(line),
      );
      expect(touchedVirtualParent).toBe(false);
      expect(commands.some((line) => /STATUS\s+"?\[Gmail\]\/Sent Mail"?/i.test(line))).toBe(true);
      expect(commands.some((line) => /STATUS\s+"?INBOX"?/i.test(line))).toBe(true);
    } finally {
      for (const socket of sockets) socket.destroy();
      await closeServer(server);
    }
  }, 10_000);

  it('surfaces a STATUS failure for a selectable mailbox instead of reporting zeros', async () => {
    const { server } = startGmailLikeImapServer({ failStatusFor: '[Gmail]/All Mail' });
    const sockets = trackSockets(server);
    const port = await listen(server);
    const factory = createImapConnectionFactory({
      connectionTimeoutMs: 2_000,
      socketTimeoutMs: 2_000,
    });
    const connection = await factory.connect({
      host: '127.0.0.1',
      port,
      secure: false,
      username: 'user',
      password: 'pass',
      proxyUrl: null,
    });
    try {
      const failure = await connection.listFolders().catch((err: unknown) => err);
      if (!(failure instanceof ImapConnectionError)) {
        throw new Error(`expected ImapConnectionError, received ${String(failure)}`);
      }
      expect(failure.code).toBe('protocol_error');
      expect(failure.message).toContain('Mailbox is locked');
    } finally {
      await connection.close().catch(() => {});
      for (const socket of sockets) socket.destroy();
      await closeServer(server);
    }
  }, 10_000);
});

describe('IMAP selective text-part fetch for large attachments', () => {
  it('downloads only text parts and extracts attachment metadata without fetching a 25 MiB attachment', async () => {
    const commands: string[] = [];
    const plainBody = Buffer.from('Please find your May invoice attached.', 'utf8').toString(
      'base64',
    );
    const server = net.createServer((socket) => {
      socket.setEncoding('utf8');
      socket.write('* OK [CAPABILITY IMAP4rev1] fake selective IMAP ready\r\n');
      let buffer = '';
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        let end = buffer.indexOf('\r\n');
        while (end >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          commands.push(line);
          const match = /^(\S+)\s+(\S+)(?:\s+(.*))?$/.exec(line);
          const tag = match?.[1];
          const verb = match?.[2]?.toUpperCase();
          const rest = match?.[3] ?? '';
          if (tag && verb) {
            if (verb === 'CAPABILITY') {
              socket.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK CAPABILITY completed\r\n`);
            } else if (verb === 'LOGIN') {
              socket.write(`${tag} OK LOGIN completed\r\n`);
            } else if (verb === 'SELECT' || verb === 'EXAMINE') {
              socket.write(
                `* 1 EXISTS\r\n* OK [UIDNEXT 2] next\r\n* OK [UIDVALIDITY 9] valid\r\n${tag} OK SELECT completed\r\n`,
              );
            } else if (verb === 'UID' && /BODYSTRUCTURE/i.test(rest)) {
              const envelope =
                '("Wed, 23 Dec 2026 08:00:00 +0000" "May Invoice" (("Billing" NIL "billing" "example.com")) NIL NIL (("Me" NIL "me" "example.com")) NIL NIL NIL "<inv-25mb@example.com>")';
              const bodyStructure =
                '(("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "BASE64" 52 1 NIL NIL NIL)("APPLICATION" "PDF" ("NAME" "invoice-may.pdf") NIL NIL "BASE64" 26214400 NIL ("ATTACHMENT" ("FILENAME" "invoice-may.pdf")) NIL) "MIXED")';
              socket.write(
                `* 1 FETCH (UID 1 RFC822.SIZE 26220000 INTERNALDATE "23-Dec-2026 08:00:00 +0000" ENVELOPE ${envelope} BODYSTRUCTURE ${bodyStructure})\r\n`,
              );
              socket.write(`${tag} OK UID FETCH completed\r\n`);
            } else if (verb === 'UID' && /BODY\.PEEK\[1\]/i.test(rest)) {
              socket.write(`* 1 FETCH (UID 1 BODY[1] {${plainBody.length}}\r\n${plainBody})\r\n`);
              socket.write(`${tag} OK UID FETCH completed\r\n`);
            } else if (verb === 'LOGOUT') {
              socket.write(`* BYE logging out\r\n${tag} OK LOGOUT completed\r\n`);
              socket.end();
            } else {
              socket.write(`${tag} OK ${verb} completed\r\n`);
            }
          }
          end = buffer.indexOf('\r\n');
        }
      });
    });
    const sockets = trackSockets(server);
    const port = await listen(server);
    const factory = createImapConnectionFactory({
      connectionTimeoutMs: 2_000,
      socketTimeoutMs: 2_000,
      maxMessageBytes: 10 * 1024 * 1024,
    });
    try {
      const connection = await factory.connect({
        host: '127.0.0.1',
        port,
        secure: false,
        username: 'user',
        password: 'pass',
        proxyUrl: null,
      });
      try {
        const messages = await connection.fetchRange('INBOX', 1, 1);
        expect(messages).toHaveLength(1);
        const msg = messages[0]!;
        expect(msg.oversized).toBeUndefined();
        expect(msg.envelope).toMatchObject({
          subject: 'May Invoice',
          fromName: 'Billing',
          fromAddress: 'billing@example.com',
          messageId: '<inv-25mb@example.com>',
        });
        expect(msg.attachments).toEqual([
          {
            filename: 'invoice-may.pdf',
            contentType: 'application/pdf',
            size: Math.floor(26_214_400 * 0.75),
          },
        ]);
        expect(msg.source.toString('utf8')).toContain(plainBody);
        // Never requested full message body (`BODY.PEEK[]`) or the 25 MiB PDF attachment (`BODY.PEEK[2]`).
        expect(commands.some((cmd) => /BODY\.PEEK\[1\]/i.test(cmd))).toBe(true);
        expect(commands.some((cmd) => /BODY\.PEEK\[\]/i.test(cmd))).toBe(false);
        expect(commands.some((cmd) => /BODY\.PEEK\[2\]/i.test(cmd))).toBe(false);
      } finally {
        await connection.close();
      }
    } finally {
      for (const socket of sockets) socket.destroy();
      await closeServer(server);
    }
  }, 10_000);

  it('falls back to full-source fetch when selective bodyParts returns empty on a message with unknown size', async () => {
    const commands: string[] = [];
    const rawMessage = [
      'From: Sender <sender@example.com>',
      'Subject: Fallback Mail',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Recovered via full source.',
    ].join('\r\n');
    const server = net.createServer((socket) => {
      socket.setEncoding('utf8');
      socket.write('* OK [CAPABILITY IMAP4rev1] fake fallback IMAP ready\r\n');
      let buffer = '';
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        let end = buffer.indexOf('\r\n');
        while (end >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          commands.push(line);
          const match = /^(\S+)\s+(\S+)(?:\s+(.*))?$/.exec(line);
          const tag = match?.[1];
          const verb = match?.[2]?.toUpperCase();
          const rest = match?.[3] ?? '';
          if (tag && verb) {
            if (verb === 'CAPABILITY') {
              socket.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK CAPABILITY completed\r\n`);
            } else if (verb === 'LOGIN') {
              socket.write(`${tag} OK LOGIN completed\r\n`);
            } else if (verb === 'SELECT' || verb === 'EXAMINE') {
              socket.write(
                `* 1 EXISTS\r\n* OK [UIDNEXT 2] next\r\n* OK [UIDVALIDITY 9] valid\r\n${tag} OK SELECT completed\r\n`,
              );
            } else if (verb === 'UID' && /BODYSTRUCTURE/i.test(rest)) {
              const bodyStructure =
                '(("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" 26 1 NIL NIL NIL)("APPLICATION" "PDF" ("NAME" "a.pdf") NIL NIL "BASE64" 100 NIL ("ATTACHMENT" ("FILENAME" "a.pdf")) NIL) "MIXED")';
              socket.write(
                `* 1 FETCH (UID 1 INTERNALDATE "23-Dec-2026 08:00:00 +0000" BODYSTRUCTURE ${bodyStructure})\r\n`,
              );
              socket.write(`${tag} OK UID FETCH completed\r\n`);
            } else if (verb === 'UID' && /BODY\.PEEK\[1\]/i.test(rest)) {
              // Simulate a server returning no body part payload.
              socket.write(`${tag} OK UID FETCH completed\r\n`);
            } else if (verb === 'UID' && /BODY\.PEEK\[\]/i.test(rest)) {
              socket.write(
                `* 1 FETCH (UID 1 RFC822.SIZE ${rawMessage.length} BODY[] {${rawMessage.length}}\r\n${rawMessage})\r\n`,
              );
              socket.write(`${tag} OK UID FETCH completed\r\n`);
            } else if (verb === 'LOGOUT') {
              socket.write(`* BYE logging out\r\n${tag} OK LOGOUT completed\r\n`);
              socket.end();
            } else {
              socket.write(`${tag} OK ${verb} completed\r\n`);
            }
          }
          end = buffer.indexOf('\r\n');
        }
      });
    });
    const sockets = trackSockets(server);
    const port = await listen(server);
    const factory = createImapConnectionFactory({
      connectionTimeoutMs: 2_000,
      socketTimeoutMs: 2_000,
    });
    try {
      const connection = await factory.connect({
        host: '127.0.0.1',
        port,
        secure: false,
        username: 'user',
        password: 'pass',
        proxyUrl: null,
      });
      try {
        const messages = await connection.fetchRange('INBOX', 1, 1);
        expect(messages).toHaveLength(1);
        expect(messages[0]?.source.toString('utf8')).toContain('Recovered via full source.');
        expect(commands.some((cmd) => /BODY\.PEEK\[\]/i.test(cmd))).toBe(true);
      } finally {
        await connection.close();
      }
    } finally {
      for (const socket of sockets) socket.destroy();
      await closeServer(server);
    }
  }, 10_000);
});
