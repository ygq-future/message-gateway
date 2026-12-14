import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono, type MiddlewareHandler } from 'hono';
import {
  FederationDirectory,
  bindPeerScope,
  configurePeers,
  decodeInviteCode,
  deriveLocalSsoKey,
  disposePeers,
  getActiveFederationDirectory,
  getPeer,
  peerDirectoryFilePath,
  runWithPeerScope,
} from './index';
import { createPeerAuthMiddleware, getRequestPeerId } from './peer-auth';
import { registerPeerRoutesWithDirectory } from './routes';
import {
  FEDERATION_PEER_ID_HEADER,
  FEDERATION_REMOTE_BASE_PATH,
  FederationError,
  normalizeFederationUrl,
  pairConfirmationProof,
} from './types';

const tempDirs: string[] = [];
const servers: Bun.Server<undefined>[] = [];

afterEach(() => {
  disposePeers();
  for (const server of servers.splice(0)) {
    void server.stop(true);
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mg-federation-'));
  tempDirs.push(dir);
  return dir;
}

interface TestNode {
  node: FederationDirectory;
  server: Bun.Server<undefined>;
  baseUrl: string;
  app: Hono;
}

const allowSession: MiddlewareHandler = async (_c, next) => {
  await next();
};

function startNode(
  id: 'mail-collector' | 'webhook-hub' | 'chat-gateway',
  token: string,
  dataDir: string,
  options?: {
    localPeers?: unknown;
    selfUrl?: string;
  },
): TestNode {
  const app = new Hono();
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch });
  servers.push(server);
  const baseUrl = options?.selfUrl ?? `http://127.0.0.1:${server.port}`;
  const node = new FederationDirectory({
    id,
    dataDir,
    token,
    selfUrl: baseUrl,
    adminUrl: baseUrl,
    localPeers: options?.localPeers,
    syncIntervalMs: 0,
    requestTimeoutMs: 2_000,
  });
  registerPeerRoutesWithDirectory(app, allowSession, node);
  // Mirror production wiring: catch-alls are registered after federation routes.
  app.all('/api/*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));
  app.all('/internal/*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));
  return { node, server, baseUrl, app };
}

function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

interface InviteBody {
  ok: true;
  invite: { code: string; expiresAt: string; url: string; adminUrl: string };
}

async function createInvite(target: TestNode): Promise<InviteBody['invite']> {
  const response = await postJson(`${target.baseUrl}/api/federation/invites`, {});
  expect(response.status).toBe(200);
  const body = (await response.json()) as InviteBody;
  return body.invite;
}

interface PairBody {
  ok: true;
  peer: { id: string; url: string; adminUrl: string; source: string; status: string };
  peers: { id: string; url: string; adminUrl: string }[];
}

async function pair(inviter: TestNode, joiner: TestNode): Promise<PairBody> {
  const invite = await createInvite(inviter);
  const response = await postJson(`${joiner.baseUrl}/api/federation/pair`, { code: invite.code });
  expect(response.status).toBe(200);
  return (await response.json()) as PairBody;
}

async function pairInviterAndJoiner(): Promise<{
  inviter: TestNode;
  joiner: TestNode;
}> {
  const inviter = startNode('webhook-hub', 'a'.repeat(32), tempDir());
  const joiner = startNode('mail-collector', 'b'.repeat(32), tempDir());
  await pair(inviter, joiner);
  return { inviter, joiner };
}

describe('federation directory seeding', () => {
  test('runtime console addresses supersede persisted origins when issuing invites', () => {
    const dataDir = tempDir();
    const options = {
      id: 'webhook-hub' as const,
      dataDir,
      token: 'h'.repeat(32),
      syncIntervalMs: 0,
    };
    const previous = new FederationDirectory({ ...options, selfUrl: 'http://127.0.0.1:13001' });
    previous.createInvite();
    const url = 'http://127.0.0.1:3001';
    const current = new FederationDirectory({ ...options, localPeers: { 'webhook-hub': { url } } });
    expect(current.getSelf()).toMatchObject({ url, adminUrl: url });
    const standalone = new FederationDirectory(options);
    standalone.setSelfFromOrigin(url, { admin: true });
    expect(standalone.getSelf()).toMatchObject({ url, adminUrl: url });
    expect(current.createInvite()).toMatchObject({ url, adminUrl: url });
  });

  test('an offline local peer stays removed after restart and can be restored or explicitly paired', async () => {
    const dir = tempDir();
    const token = 'h'.repeat(32);
    const mailToken = 'm'.repeat(32);
    const options = {
      localPeers: { 'mail-collector': { url: 'http://127.0.0.1:1', token: mailToken } },
    };
    const hub = startNode('webhook-hub', token, dir, options);
    expect(
      (await postJson(`${hub.baseUrl}/api/federation/peers/mail-collector/revoke`, {})).status,
    ).toBe(200);
    const next = startNode('webhook-hub', token, dir, options);
    expect(next.node.snapshot()).toMatchObject({ peers: [], localDefaultsAvailable: true });
    expect((await postJson(`${next.baseUrl}/api/federation/restore-local`, {})).status).toBe(200);
    expect(next.node.getPeer('mail-collector')?.url).toBe('http://127.0.0.1:1');
    const mail = startNode('mail-collector', mailToken, tempDir(), {
      localPeers: { 'webhook-hub': { url: 'http://127.0.0.1:1', token } },
    });
    await pair(mail, next);
    expect(next.node.getPeer('mail-collector')?.url).toBe(mail.baseUrl);
    expect(mail.node.getPeer('webhook-hub')?.url).toBe(next.baseUrl);
    expect(startNode('webhook-hub', token, dir, options).node.getPeer('mail-collector')?.url).toBe(
      mail.baseUrl,
    );
    const removal = await mail.node.revokePeer('webhook-hub');
    expect(removal.remoteNotified).toBe(true);
    expect(next.node.getPeer('mail-collector')).toBeUndefined();
    const afterRevoke = startNode('webhook-hub', token, dir, options);
    expect(afterRevoke.node.snapshot()).toMatchObject({ peers: [], localDefaultsAvailable: true });
  });

  test('skips self, derives local SSO keys, and never leaks secrets in snapshots', () => {
    const dir = tempDir();
    const hubToken = 'h'.repeat(32);
    const chatToken = 'c'.repeat(32);
    const node = new FederationDirectory({
      id: 'mail-collector',
      dataDir: dir,
      token: 'm'.repeat(32),
      syncIntervalMs: 0,
      localPeers: {
        'mail-collector': { url: 'http://127.0.0.1:3100', adminUrl: 'http://127.0.0.1:3100' },
        'webhook-hub': {
          url: 'http://127.0.0.1:3001/',
          adminUrl: 'http://127.0.0.1:3001',
          token: hubToken,
          ssoKey: 's'.repeat(64),
        },
        'chat-gateway': { url: 'http://127.0.0.1:3200', token: chatToken },
      },
    });

    expect(node.getSelf()).toEqual({
      id: 'mail-collector',
      url: 'http://127.0.0.1:3100',
      adminUrl: 'http://127.0.0.1:3100',
    });
    expect(node.getPeer('mail-collector')).toBeUndefined();
    expect(node.getPeer('webhook-hub')).toEqual({
      url: 'http://127.0.0.1:3001',
      adminUrl: 'http://127.0.0.1:3001',
      token: hubToken,
      ssoKey: 's'.repeat(64),
    });
    expect(node.getPeer('chat-gateway')?.ssoKey).toBe(deriveLocalSsoKey(chatToken));

    const serialized = JSON.stringify(node.snapshot());
    expect(serialized).not.toContain(hubToken);
    expect(serialized).not.toContain('s'.repeat(64));
    expect(node.directoryPath).toBe(peerDirectoryFilePath(dir, 'mail-collector'));
  });

  test('sharedLocalToken seeds follow live local token rotation', () => {
    let current = 'a'.repeat(32);
    const node = new FederationDirectory({
      id: 'mail-collector',
      dataDir: tempDir(),
      token: 'm'.repeat(32),
      syncIntervalMs: 0,
      currentToken: () => current,
      localPeers: {
        'webhook-hub': {
          url: 'http://127.0.0.1:3001',
          adminUrl: 'http://127.0.0.1:3001',
          sharedLocalToken: true,
          ssoKey: 's'.repeat(64),
        },
        'chat-gateway': {
          url: 'http://127.0.0.1:3200',
          token: 'c'.repeat(32),
        },
      },
    });

    expect(node.getPeer('webhook-hub')?.token).toBe('a'.repeat(32));
    current = 'b'.repeat(32);
    expect(node.getPeer('webhook-hub')?.token).toBe('b'.repeat(32));
    expect(node.getPeer('chat-gateway')?.token).toBe('c'.repeat(32));
    expect(node.authenticateRemote('b'.repeat(32), 'webhook-hub')).toBe('webhook-hub');
    expect(node.authenticateRemote('a'.repeat(32), 'webhook-hub')).toBeUndefined();
    node.dispose();
  });

  test('rejects unknown ids, insecure non-loopback URLs, and remote forms of self-pairing', () => {
    expect(
      () =>
        new FederationDirectory({
          id: 'not-a-service',
          dataDir: tempDir(),
          token: 'x'.repeat(32),
          syncIntervalMs: 0,
        }),
    ).toThrow(FederationError);
    expect(() => normalizeFederationUrl('http://remote.example')).toThrow(FederationError);
    expect(normalizeFederationUrl('http://127.0.0.1:3000/')).toBe('http://127.0.0.1:3000');
    expect(normalizeFederationUrl('https://peer.example/')).toBe('https://peer.example');
  });
});

describe('reciprocal pairing', () => {
  test('exchanges independent tokens and secrets, hides them from admin JSON, and rotates on re-pair', async () => {
    const { inviter, joiner } = await pairInviterAndJoiner();

    const joinerView = joiner.node.getPeer('webhook-hub');
    const inviterView = inviter.node.getPeer('mail-collector');
    expect(joinerView).toBeDefined();
    expect(inviterView).toBeDefined();
    expect(joinerView?.token).not.toBe(inviterView?.token);
    expect(joinerView?.ssoKey).toBe(inviterView?.ssoKey);
    expect(joinerView?.ssoKey).toHaveLength(64);

    const directoryResponse = await fetch(`${joiner.baseUrl}/api/federation/directory`);
    expect(directoryResponse.status).toBe(200);
    const directoryText = await directoryResponse.text();
    expect(directoryText).not.toContain(joinerView?.token ?? '');
    expect(directoryText).not.toContain(joinerView?.ssoKey ?? '');
    expect(JSON.parse(directoryText)).toMatchObject({
      ok: true,
      self: { id: 'mail-collector' },
      peers: [{ id: 'webhook-hub', source: 'pair', status: 'online' }],
    });

    const firstToken = joinerView?.token ?? '';
    const firstSsoKey = joinerView?.ssoKey ?? '';
    await pair(inviter, joiner);

    const rotated = joiner.node.getPeer('webhook-hub');
    expect(rotated?.token).not.toBe(firstToken);
    expect(rotated?.ssoKey).not.toBe(firstSsoKey);
    expect(inviter.node.getPeer('mail-collector')?.ssoKey).toBe(rotated?.ssoKey);

    const stale = await fetch(`${inviter.baseUrl}${FEDERATION_REMOTE_BASE_PATH}/directory`, {
      headers: {
        authorization: `Bearer ${firstToken}`,
        [FEDERATION_PEER_ID_HEADER]: 'mail-collector',
      },
    });
    expect(stale.status).toBe(401);

    const synced = await joiner.node.sync();
    expect(synced.find((peer) => peer.id === 'webhook-hub')?.status).toBe('online');
  });

  test('persists pairings under the service-namespaced directory file', async () => {
    const { inviter, joiner } = await pairInviterAndJoiner();
    const expected = inviter.node.getPeer('mail-collector');
    inviter.node.dispose();

    const reloaded = new FederationDirectory({
      id: 'webhook-hub',
      dataDir: inviter.node.dataDir,
      token: 'a'.repeat(32),
      selfUrl: inviter.baseUrl,
      syncIntervalMs: 0,
    });
    expect(reloaded.getPeer('mail-collector')).toEqual(expected);

    const otherService = new FederationDirectory({
      id: 'chat-gateway',
      dataDir: inviter.node.dataDir,
      token: 'c'.repeat(32),
      syncIntervalMs: 0,
    });
    expect(otherService.getPeer('mail-collector')).toBeUndefined();
    expect(otherService.directoryPath).toBe(
      peerDirectoryFilePath(inviter.node.dataDir, 'chat-gateway'),
    );
    expect(joiner.node.getPeer('webhook-hub')).toBeDefined();
  });

  test('invite codes are one-time and carry the inviter origin', async () => {
    const inviter = startNode('webhook-hub', 'a'.repeat(32), tempDir());
    const joiner = startNode('mail-collector', 'b'.repeat(32), tempDir());
    const invite = await createInvite(inviter);
    expect(decodeInviteCode(invite.code).url).toBe(inviter.baseUrl);

    const claim = {
      code: invite.code,
      peer: { id: 'mail-collector', url: joiner.baseUrl, adminUrl: joiner.baseUrl },
      token: 't'.repeat(32),
    };
    const first = await postJson(
      `${inviter.baseUrl}${FEDERATION_REMOTE_BASE_PATH}/pair/claim`,
      claim,
    );
    expect(first.status).toBe(200);
    const second = await postJson(
      `${inviter.baseUrl}${FEDERATION_REMOTE_BASE_PATH}/pair/claim`,
      claim,
    );
    expect(second.status).toBe(404);
  });

  test('revocation removes both sides and reports remote notification', async () => {
    const { inviter, joiner } = await pairInviterAndJoiner();
    const response = await postJson(
      `${joiner.baseUrl}/api/federation/peers/webhook-hub/revoke`,
      {},
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      revokedId: 'webhook-hub',
      remoteNotified: true,
    });
    expect(joiner.node.getPeer('webhook-hub')).toBeUndefined();
    expect(inviter.node.getPeer('mail-collector')).toBeUndefined();
  });

  test('revocation drops local trust before remote notification completes', async () => {
    const { joiner } = await pairInviterAndJoiner();
    const revocation = joiner.node.revokePeer('webhook-hub', { notify: false });
    expect(joiner.node.getPeer('webhook-hub')).toBeUndefined();
    await revocation;
  });

  test('concurrent pairing attempts keep the winning connection', async () => {
    const inviter = startNode('webhook-hub', 'a'.repeat(32), tempDir());
    const joiner = startNode('mail-collector', 'b'.repeat(32), tempDir());
    const invite = await createInvite(inviter);
    const attempts = await Promise.allSettled([
      joiner.node.pairWith({ code: invite.code }),
      joiner.node.pairWith({ code: invite.code }),
    ]);
    expect(attempts.some((attempt) => attempt.status === 'fulfilled')).toBe(true);
    expect(joiner.node.getPeer('webhook-hub')).toBeDefined();
    expect(inviter.node.getPeer('mail-collector')).toBeDefined();
  });

  test('a replacement survives inviter restart and leaves active trust intact until confirmed', async () => {
    const dir = tempDir();
    const hub = startNode('webhook-hub', 'h'.repeat(32), dir);
    const mail = startNode('mail-collector', 'm'.repeat(32), tempDir());
    await pair(hub, mail);
    const original = hub.node.getPeer('mail-collector');
    const claim = hub.node.claimInvite({
      code: hub.node.createInvite().code,
      peer: mail.node.getSelf(),
      token: 'n'.repeat(32),
    });
    const restarted = startNode('webhook-hub', 'h'.repeat(32), dir);
    expect(restarted.node.getPeer('mail-collector')).toEqual(original);
    expect(restarted.node.validatePeerToken(claim.token)).toBeUndefined();
    restarted.node.confirmPairing(
      'mail-collector',
      pairConfirmationProof(claim.ssoKey, 'webhook-hub', 'mail-collector'),
    );
    expect(restarted.node.validatePeerToken(claim.token)).toBe('mail-collector');
    expect(restarted.node.getPeer('mail-collector')?.ssoKey).toBe(claim.ssoKey);
  });

  test('equivalent loopback names do not displace an active direct pairing', async () => {
    const hub = startNode('webhook-hub', 'h'.repeat(32), tempDir());
    const chat = startNode('chat-gateway', 'c'.repeat(32), tempDir());
    const mail = startNode('mail-collector', 'm'.repeat(32), tempDir());
    await pair(chat, hub);
    const key = hub.node.getPeer('chat-gateway')?.ssoKey;
    await pair(hub, mail);
    await pair(chat, mail);
    const alias = chat.baseUrl.replace('127.0.0.1', 'localhost');
    mail.node.updatePeerUrls('chat-gateway', { url: alias, adminUrl: alias });
    await hub.node.sync();
    expect(hub.node.getPeer('chat-gateway')?.ssoKey).toBe(key);
  });

  test('expired pending pairings are pruned and do not block re-pairing', () => {
    let now = Date.now();
    const node = new FederationDirectory({
      id: 'webhook-hub',
      dataDir: tempDir(),
      token: 'h'.repeat(32),
      selfUrl: 'http://127.0.0.1:3001',
      syncIntervalMs: 0,
      now: () => now,
    });
    const peer = {
      id: 'mail-collector' as const,
      url: 'http://127.0.0.1:3100',
      adminUrl: 'http://127.0.0.1:3100',
    };
    expect(() =>
      node.claimInvite({ code: node.createInvite().code, peer, token: 't'.repeat(32) }),
    ).not.toThrow();
    expect(node.snapshotPeers()).toHaveLength(0);

    now += 61 * 60 * 1000;
    expect(() =>
      node.claimInvite({ code: node.createInvite().code, peer, token: 't'.repeat(32) }),
    ).not.toThrow();
  });

  test('pending pair tokens authenticate confirmation only', async () => {
    const inviter = startNode('webhook-hub', 'a'.repeat(32), tempDir());
    const joiner = startNode('mail-collector', 'b'.repeat(32), tempDir());
    const invite = await createInvite(inviter);
    const claimResponse = await postJson(
      `${inviter.baseUrl}${FEDERATION_REMOTE_BASE_PATH}/pair/claim`,
      {
        code: invite.code,
        peer: { id: 'mail-collector', url: joiner.baseUrl, adminUrl: joiner.baseUrl },
        token: 't'.repeat(32),
      },
    );
    expect(claimResponse.status).toBe(200);
    const claimed = (await claimResponse.json()) as { token: string; ssoKey: string };

    const unauthorized = await fetch(`${inviter.baseUrl}${FEDERATION_REMOTE_BASE_PATH}/directory`, {
      headers: { authorization: `Bearer ${claimed.token}` },
    });
    expect(unauthorized.status).toBe(401);

    const proof = pairConfirmationProof(claimed.ssoKey, 'webhook-hub', 'mail-collector');
    const confirmed = await postJson(
      `${inviter.baseUrl}${FEDERATION_REMOTE_BASE_PATH}/pair/confirm`,
      { proof },
      { authorization: `Bearer ${claimed.token}` },
    );
    expect(confirmed.status).toBe(200);

    const authorized = await fetch(`${inviter.baseUrl}${FEDERATION_REMOTE_BASE_PATH}/directory`, {
      headers: { authorization: `Bearer ${claimed.token}` },
    });
    expect(authorized.status).toBe(200);
  });

  test('three peers form a complete reciprocal directory over invite pairing', async () => {
    const mail = startNode('mail-collector', 'm'.repeat(32), tempDir());
    const hub = startNode('webhook-hub', 'h'.repeat(32), tempDir());
    const chat = startNode('chat-gateway', 'c'.repeat(32), tempDir());

    await pair(mail, hub);
    await pair(hub, chat);
    await pair(chat, mail);

    const expected = {
      'mail-collector': ['webhook-hub', 'chat-gateway'],
      'webhook-hub': ['mail-collector', 'chat-gateway'],
      'chat-gateway': ['mail-collector', 'webhook-hub'],
    } as const;
    for (const node of [mail, hub, chat]) {
      const ids = node.node
        .snapshotPeers()
        .map((peer) => peer.id)
        .sort();
      expect(ids).toEqual([...expected[node.node.id]].sort());
    }

    const results = await Promise.all([mail.node.sync(), hub.node.sync(), chat.node.sync()]);
    for (const peers of results) {
      expect(peers).toHaveLength(2);
      expect(peers.every((peer) => peer.status === 'online')).toBe(true);
    }
  });

  test('the shared hub projects one-hop navigation without transitive or persistent trust', async () => {
    const mail = startNode('mail-collector', 'm'.repeat(32), tempDir());
    const hub = startNode('webhook-hub', 'h'.repeat(32), tempDir());
    const chat = startNode('chat-gateway', 'c'.repeat(32), tempDir());

    await pair(mail, hub);
    await pair(hub, chat);
    await Promise.all([mail.node.sync(), chat.node.sync()]);

    const mailSnapshot = mail.node.snapshot();
    expect(mailSnapshot.peers.map((peer) => peer.id)).toEqual(['webhook-hub']);
    expect(mailSnapshot.mediated).toEqual([
      { id: 'chat-gateway', url: chat.baseUrl, adminUrl: chat.baseUrl, via: 'webhook-hub' },
    ]);
    expect(mail.node.getPeer('chat-gateway')).toBeUndefined();

    const chatSnapshot = chat.node.snapshot();
    expect(chatSnapshot.peers.map((peer) => peer.id)).toEqual(['webhook-hub']);
    expect(chatSnapshot.mediated).toEqual([
      { id: 'mail-collector', url: mail.baseUrl, adminUrl: mail.baseUrl, via: 'webhook-hub' },
    ]);
    expect(chat.node.getPeer('mail-collector')).toBeUndefined();

    // Runtime-only hint: no indirect pairing or token is ever persisted.
    expect(readFileSync(mail.node.directoryPath, 'utf8')).not.toContain('chat-gateway');
    const reloaded = new FederationDirectory({
      id: 'mail-collector',
      dataDir: mail.node.dataDir,
      token: 'm'.repeat(32),
      syncIntervalMs: 0,
    });
    expect(reloaded.getPeer('chat-gateway')).toBeUndefined();
    expect(reloaded.snapshot().mediated).toEqual([]);
    reloaded.dispose();

    // Revoking the target side of the hub drops the projection everywhere.
    await hub.node.revokePeer('chat-gateway');
    await mail.node.sync();
    expect(mail.node.snapshot().mediated).toEqual([]);

    // Re-pair, then revoking the source side of the hub also drops it.
    await pair(hub, chat);
    await mail.node.sync();
    expect(mail.node.snapshot().mediated.map((peer) => peer.id)).toEqual(['chat-gateway']);
    await mail.node.revokePeer('webhook-hub');
    expect(mail.node.snapshot().mediated).toEqual([]);
    expect(mail.node.snapshot().peers).toEqual([]);
  });

  test('any directly paired console can broker between the remaining two', async () => {
    const pairs = {
      'webhook-hub': ['mail-collector', 'chat-gateway'],
      'mail-collector': ['webhook-hub', 'chat-gateway'],
      'chat-gateway': ['mail-collector', 'webhook-hub'],
    } as const;
    for (const broker of ['webhook-hub', 'mail-collector', 'chat-gateway'] as const) {
      const nodes = {
        'mail-collector': startNode('mail-collector', 'm'.repeat(32), tempDir()),
        'webhook-hub': startNode('webhook-hub', 'h'.repeat(32), tempDir()),
        'chat-gateway': startNode('chat-gateway', 'c'.repeat(32), tempDir()),
      } as const;
      const [first, second] = pairs[broker];

      await pair(nodes[broker], nodes[first]);
      await pair(nodes[broker], nodes[second]);

      // No explicit sync: joining the second endpoint publishes to the first one.
      expect(nodes[broker].node.snapshot().mediated).toEqual([]);
      expect(
        nodes[broker].node
          .snapshotPeers()
          .map((peer) => peer.id)
          .sort(),
      ).toEqual([first, second].sort());

      for (const [nodeId, targetId] of [
        [first, second],
        [second, first],
      ] as const) {
        const snapshot = nodes[nodeId].node.snapshot();
        expect(snapshot.peers.map((peer) => peer.id)).toEqual([broker]);
        expect(snapshot.mediated).toEqual([
          {
            id: targetId,
            url: nodes[targetId].baseUrl,
            adminUrl: nodes[targetId].baseUrl,
            via: broker,
          },
        ]);
        expect(nodes[nodeId].node.getPeer(targetId)).toBeUndefined();
      }
    }
  });
});

describe('self URL origin handling', () => {
  test('remote request origins cannot replace the browser-facing admin URL', () => {
    const node = new FederationDirectory({
      id: 'webhook-hub',
      dataDir: tempDir(),
      token: 'a'.repeat(32),
      selfUrl: 'https://hub.example',
      syncIntervalMs: 0,
    });
    expect(node.getSelf().adminUrl).toBe('https://hub.example');

    node.setSelfFromOrigin('http://127.0.0.1:13100');
    expect(node.getSelf().adminUrl).toBe('https://hub.example');

    node.setSelfFromOrigin('http://127.0.0.1:3001', { admin: true });
    expect(node.getSelf().adminUrl).toBe('http://127.0.0.1:3001');
  });

  test('explicit reverse-proxy admin URL is never overwritten by request origins', () => {
    const node = new FederationDirectory({
      id: 'mail-collector',
      dataDir: tempDir(),
      token: 'm'.repeat(32),
      selfUrl: 'https://collector.internal.example',
      adminUrl: 'https://collector.example.com',
      syncIntervalMs: 0,
    });
    node.setSelfFromOrigin('http://127.0.0.1:13100', { admin: true });
    expect(node.getSelf()).toEqual({
      id: 'mail-collector',
      url: 'https://collector.internal.example',
      adminUrl: 'https://collector.example.com',
    });
  });
});

describe('per-service federation scopes', () => {
  test('isolates concurrent directories and keeps bound async handlers scoped', async () => {
    const previousLocalPeers = process.env.MG_LOCAL_PEERS;
    const previousInterval = process.env.MG_FEDERATION_SYNC_INTERVAL_MS;
    process.env.MG_LOCAL_PEERS = JSON.stringify({
      'mail-collector': {
        url: 'http://127.0.0.1:3100',
        adminUrl: 'http://127.0.0.1:3100',
        token: 'm'.repeat(32),
      },
      'webhook-hub': {
        url: 'http://127.0.0.1:3001',
        adminUrl: 'http://127.0.0.1:3001',
        token: 'h'.repeat(32),
      },
      'chat-gateway': {
        url: 'http://127.0.0.1:3200',
        adminUrl: 'http://127.0.0.1:3200',
        token: 'c'.repeat(32),
      },
    });
    process.env.MG_FEDERATION_SYNC_INTERVAL_MS = '0';

    const scopedDirectories: FederationDirectory[] = [];
    try {
      const [mail, hub] = await Promise.all([
        runWithPeerScope(async () => {
          configurePeers({
            id: 'mail-collector',
            dataDir: tempDir(),
            token: 'm'.repeat(32),
          });
          const directory = getActiveFederationDirectory();
          await Promise.resolve();
          return { directory, peerToken: getPeer('webhook-hub')?.token };
        }),
        runWithPeerScope(async () => {
          configurePeers({
            id: 'webhook-hub',
            dataDir: tempDir(),
            token: 'h'.repeat(32),
          });
          const directory = getActiveFederationDirectory();
          await Promise.resolve();
          return { directory, peerToken: getPeer('mail-collector')?.token };
        }),
      ]);

      expect(mail.directory?.id).toBe('mail-collector');
      expect(hub.directory?.id).toBe('webhook-hub');
      expect(mail.directory).not.toBe(hub.directory);
      expect(mail.peerToken).toBe('h'.repeat(32));
      expect(hub.peerToken).toBe('m'.repeat(32));
      expect(getActiveFederationDirectory()).toBeUndefined();
      if (mail.directory) scopedDirectories.push(mail.directory);
      if (hub.directory) scopedDirectories.push(hub.directory);

      const chat = runWithPeerScope(() => {
        configurePeers({
          id: 'chat-gateway',
          dataDir: tempDir(),
          token: 'c'.repeat(32),
        });
        const directory = getActiveFederationDirectory();
        const app = new Hono();
        app.get('/scope', (c) => c.json({ id: getActiveFederationDirectory()?.id ?? null }));
        const server = Bun.serve({
          hostname: '127.0.0.1',
          port: 0,
          fetch: bindPeerScope(app.fetch),
        });
        servers.push(server);
        const handler = bindPeerScope(async () => {
          await Promise.resolve();
          return getActiveFederationDirectory();
        });
        return { directory, handler, server };
      });

      if (chat.directory) scopedDirectories.push(chat.directory);
      expect(await chat.handler()).toBe(chat.directory);

      const response = await fetch(`http://127.0.0.1:${chat.server.port}/scope`);
      expect(await response.json()).toEqual({ id: 'chat-gateway' });
    } finally {
      for (const directory of scopedDirectories) directory.dispose();
      if (previousLocalPeers === undefined) {
        delete process.env.MG_LOCAL_PEERS;
      } else {
        process.env.MG_LOCAL_PEERS = previousLocalPeers;
      }
      if (previousInterval === undefined) {
        delete process.env.MG_FEDERATION_SYNC_INTERVAL_MS;
      } else {
        process.env.MG_FEDERATION_SYNC_INTERVAL_MS = previousInterval;
      }
    }
  });

  test('preserves the default singleton outside scopes', () => {
    configurePeers({ id: 'mail-collector', dataDir: tempDir(), token: 'm'.repeat(32) });
    expect(getActiveFederationDirectory()?.id).toBe('mail-collector');
    configurePeers({ id: 'webhook-hub', dataDir: tempDir(), token: 'h'.repeat(32) });
    expect(getActiveFederationDirectory()?.id).toBe('webhook-hub');
  });
});

describe('trusted URL updates and health', () => {
  test('an authenticated peer can update its own advertised admin URL', async () => {
    const { inviter, joiner } = await pairInviterAndJoiner();
    const token = joiner.node.getPeer('webhook-hub')?.token ?? '';
    const response = await postJson(
      `${inviter.baseUrl}${FEDERATION_REMOTE_BASE_PATH}/announce`,
      { url: joiner.baseUrl, adminUrl: 'http://127.0.0.1:3999' },
      {
        authorization: `Bearer ${token}`,
        [FEDERATION_PEER_ID_HEADER]: 'mail-collector',
      },
    );
    expect(response.status).toBe(200);
    expect(inviter.node.snapshotPeers()[0]?.adminUrl).toBe('http://127.0.0.1:3999');

    const denied = await postJson(
      `${inviter.baseUrl}${FEDERATION_REMOTE_BASE_PATH}/announce`,
      { url: joiner.baseUrl, adminUrl: joiner.baseUrl },
      { authorization: 'Bearer wrong-token', [FEDERATION_PEER_ID_HEADER]: 'mail-collector' },
    );
    expect(denied.status).toBe(401);
  });

  test('sync marks reachable local peers online and unreachable peers offline', async () => {
    let fetchCalls = 0;
    let online = true;
    const fetchImpl = (() => {
      fetchCalls += 1;
      if (!online) return Promise.reject(new Error('peer down'));
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }) as unknown as typeof fetch;

    const node = new FederationDirectory({
      id: 'mail-collector',
      dataDir: tempDir(),
      token: 'm'.repeat(32),
      selfUrl: 'http://127.0.0.1:3100',
      syncIntervalMs: 0,
      requestTimeoutMs: 500,
      fetchImpl,
      localPeers: {
        'webhook-hub': {
          url: 'http://127.0.0.1:3001',
          adminUrl: 'http://127.0.0.1:3001',
          token: 'h'.repeat(32),
        },
      },
    });

    expect(fetchCalls).toBeGreaterThan(0);
    const synced = await node.sync();
    expect(synced[0]).toMatchObject({ id: 'webhook-hub', status: 'online' });
    expect(synced[0]?.checkedAt).not.toBeNull();

    online = false;
    const offline = await node.sync();
    expect(offline[0]?.status).toBe('offline');
  });
});

describe('peer token authentication', () => {
  test('business middleware accepts local and hashed pair tokens with caller scoping', async () => {
    const { inviter, joiner } = await pairInviterAndJoiner();
    configurePeers({ id: 'webhook-hub', dataDir: inviter.node.dataDir, token: 'a'.repeat(32) });
    const active = getActiveFederationDirectory();
    expect(active).toBeDefined();

    const pairToken = joiner.node.getPeer('webhook-hub')?.token ?? '';
    expect(active?.validatePeerToken(pairToken)).toBe('mail-collector');

    const app = new Hono();
    app.get(
      '/scoped',
      createPeerAuthMiddleware({ localToken: 'a'.repeat(32), expectedPeerIds: 'mail-collector' }),
      (c) => c.json({ ok: true, peer: getRequestPeerId(c) }),
    );
    app.get(
      '/other',
      createPeerAuthMiddleware({ localToken: 'a'.repeat(32), expectedPeerIds: 'chat-gateway' }),
      (c) => c.text('unreachable'),
    );

    const accepted = await app.request('/scoped', {
      headers: { authorization: `Bearer ${pairToken}` },
    });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ ok: true, peer: 'mail-collector' });

    const local = await app.request('/scoped', {
      headers: { authorization: `Bearer ${'a'.repeat(32)}` },
    });
    expect(local.status).toBe(200);

    const forbidden = await app.request('/other', {
      headers: { authorization: `Bearer ${pairToken}` },
    });
    expect(forbidden.status).toBe(403);

    const unauthorized = await app.request('/scoped', {
      headers: { authorization: 'Bearer nope' },
    });
    expect(unauthorized.status).toBe(401);
  });

  test('loopback services cannot pair with remote HTTPS peers', async () => {
    const node = new FederationDirectory({
      id: 'mail-collector',
      dataDir: tempDir(),
      token: 'm'.repeat(32),
      selfUrl: 'http://127.0.0.1:3100',
      syncIntervalMs: 0,
    });
    const invite = node.createInvite();
    const error = await node
      .pairWith({ code: invite.code, url: 'https://remote.example' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FederationError);
  });
});

test('a later invitation publishes through the joining console despite historical local removals', async () => {
  const mail = startNode('mail-collector', 'm'.repeat(32), tempDir());
  const hub = startNode('webhook-hub', 'h'.repeat(32), tempDir(), {
    localPeers: { 'chat-gateway': { url: 'http://127.0.0.1:13200', token: 'a'.repeat(32) } },
  });
  const chat = startNode('chat-gateway', 'c'.repeat(32), tempDir(), {
    localPeers: { 'webhook-hub': { url: 'http://127.0.0.1:13001', token: 'a'.repeat(32) } },
  });
  await hub.node.revokePeer('chat-gateway');
  await chat.node.revokePeer('webhook-hub');
  await pair(hub, mail);
  await pair(chat, mail);
  expect(hub.node.snapshot().mediated).toMatchObject([
    { id: 'chat-gateway', adminUrl: chat.baseUrl, via: 'mail-collector' },
  ]);
  expect(chat.node.snapshot().mediated).toMatchObject([
    { id: 'webhook-hub', adminUrl: hub.baseUrl, via: 'mail-collector' },
  ]);
  const replacement = startNode('chat-gateway', 'r'.repeat(32), tempDir());
  await pair(replacement, mail);
  expect(hub.node.snapshot().mediated).toMatchObject([
    { id: 'chat-gateway', adminUrl: replacement.baseUrl },
  ]);
  expect(mail.node.getPeer('chat-gateway')?.url).toBe(replacement.baseUrl);
});

test('a fresh invitation supersedes an older direct destination on the third console', async () => {
  const mail = startNode('mail-collector', 'm'.repeat(32), tempDir());
  const dataDir = tempDir();
  const hub = startNode('webhook-hub', 'h'.repeat(32), dataDir);
  const oldChat = startNode('chat-gateway', 'c'.repeat(32), tempDir());
  const chat = startNode('chat-gateway', 'n'.repeat(32), tempDir());
  await pair(oldChat, hub);
  await pair(mail, hub);
  await pair(chat, mail);
  expect(hub.node.snapshot().peers.map((p) => p.id)).toEqual(['mail-collector']);
  expect(hub.node.snapshot().mediated).toMatchObject([{ id: 'chat-gateway', url: chat.baseUrl }]);
  expect(hub.node.getPeer('chat-gateway')).toBeUndefined();
  expect(readFileSync(hub.node.directoryPath, 'utf8')).not.toContain(oldChat.baseUrl);
  const restarted = startNode('webhook-hub', 'h'.repeat(32), dataDir);
  await restarted.node.sync();
  expect(restarted.node.snapshot().mediated).toMatchObject([
    { id: 'chat-gateway', url: chat.baseUrl },
  ]);
});

test('all local services upgrade persisted developer ports and keep their direct pairing', async () => {
  for (const [id, target, port] of [
    ['webhook-hub', 'mail-collector', 3100],
    ['mail-collector', 'chat-gateway', 3200],
    ['chat-gateway', 'webhook-hub', 3001],
  ] as const) {
    const dataDir = tempDir();
    const service = startNode(id, 's'.repeat(32), dataDir);
    const remote = startNode(target, 'r'.repeat(32), tempDir());
    await pair(remote, service);
    const stale = `http://127.0.0.1:${port + 10000}`;
    service.node.updatePeerUrls(target, { url: stale, adminUrl: stale });
    const url = `http://127.0.0.1:${port}`;
    const upgraded = new FederationDirectory({
      id,
      dataDir,
      token: 's'.repeat(32),
      localPeers: { [target]: { url, token: 'r'.repeat(32) } },
      syncIntervalMs: 0,
      fetchImpl: Object.assign(() => Promise.resolve(new Response(null, { status: 503 })), {
        preconnect: fetch.preconnect,
      }),
    });
    expect(upgraded.snapshot().peers).toMatchObject([
      { id: target, source: 'pair', url, adminUrl: url },
    ]);
    expect(readFileSync(upgraded.directoryPath, 'utf8')).not.toContain(stale);
    upgraded.dispose();
  }
});
