import { afterEach, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { MgUiProvider } from '../provider';
import { ModuleSwitcher } from '../components/shell';
import {
  ModuleDirectoryError,
  UntrustedModuleHandoffError,
  alignLoopbackUrl,
  buildModuleUrl,
  createPairingInvite,
  fetchModuleDirectory,
  isTrustedHandoffUrl,
  openModule,
  pairWithInvite,
  requestSsoHandoff,
  resolveModuleUrl,
  restoreLocalDefaults,
  revokeModulePeer,
  setModuleDirectory,
  setModuleNavigationErrorHandler,
  setModuleNavigationGuard,
  signOutEverywhere,
  toModuleLinks,
  type ModuleNavigationFailure,
} from './index';
import { createTranslator } from '../i18n/core';

const PEER = {
  id: 'mail-collector',
  url: 'http://127.0.0.1:3100',
  adminUrl: 'http://127.0.0.1:3100',
  status: 'online' as const,
  source: 'env' as const,
};

const originalFetch = globalThis.fetch;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

afterEach(() => {
  globalThis.fetch = originalFetch;
  setModuleDirectory(null);
  setModuleNavigationErrorHandler(null);
  setModuleNavigationGuard(null);
  if (originalWindow) {
    Object.defineProperty(globalThis, 'window', originalWindow);
  } else {
    Reflect.deleteProperty(globalThis, 'window');
  }
});

function stubFetch(
  handler: (url: string, init: RequestInit | undefined) => Response,
): Array<{ url: string; init: RequestInit | undefined }> {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return Promise.resolve(handler(url, init));
  }) as typeof fetch;
  return calls;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('module URL resolution', () => {
  test('joins admin origins and section paths', () => {
    expect(buildModuleUrl('http://127.0.0.1:3100', '/accounts')).toBe(
      'http://127.0.0.1:3100/accounts',
    );
    expect(buildModuleUrl('https://hub.example.com/', 'sources')).toBe(
      'https://hub.example.com/sources',
    );
    expect(buildModuleUrl('https://hub.example.com', '/')).toBe('https://hub.example.com/');
    expect(buildModuleUrl('https://hub.example.com', 'https://other.example.com/x')).toBe(
      'https://hub.example.com/',
    );
  });

  test('resolves discovered modules for the dev and remote origins', () => {
    setModuleDirectory({
      self: { ...PEER, id: 'webhook-hub', url: 'http://127.0.0.1:3001' },
      peers: [
        PEER,
        {
          id: 'chat-gateway',
          url: 'https://gateway.example.com',
          adminUrl: 'https://gateway.example.com',
          status: 'offline',
          source: 'pair',
        },
      ],
    });

    expect(resolveModuleUrl('mail-collector', '/accounts')).toBe('http://127.0.0.1:3100/accounts');
    expect(resolveModuleUrl('chat-gateway')).toBe('https://gateway.example.com/');
    expect(resolveModuleUrl('missing')).toBeUndefined();
  });

  test('keeps the current loopback hostname so local console cookies survive switching', () => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: {
          origin: 'http://localhost:3100',
          hostname: 'localhost',
          assign: () => {},
        },
      },
    });
    setModuleDirectory({
      self: { ...PEER, id: 'mail-collector', url: 'http://127.0.0.1:3100' },
      peers: [
        {
          id: 'webhook-hub',
          url: 'http://127.0.0.1:3001',
          adminUrl: 'http://127.0.0.1:3001',
          status: 'online',
          source: 'env',
        },
      ],
      mediated: [
        {
          id: 'chat-gateway',
          url: 'http://127.0.0.1:3200',
          adminUrl: 'http://127.0.0.1:3200',
          via: 'webhook-hub',
        },
      ],
    });
    const t = createTranslator('en-US');
    const links = toModuleLinks(
      {
        self: { ...PEER, id: 'mail-collector', url: 'http://127.0.0.1:3100' },
        peers: [
          {
            id: 'webhook-hub',
            url: 'http://127.0.0.1:3001',
            adminUrl: 'http://127.0.0.1:3001',
            status: 'online',
            source: 'env',
          },
        ],
        mediated: [
          {
            id: 'chat-gateway',
            url: 'http://127.0.0.1:3200',
            adminUrl: 'http://127.0.0.1:3200',
            via: 'webhook-hub',
          },
        ],
      },
      t,
    );

    expect(links.find((link) => link.id === 'webhook-hub')?.href).toBe('http://localhost:3001');
    expect(links.find((link) => link.id === 'chat-gateway')).toMatchObject({
      href: 'http://localhost:3200',
      viaLabel: 'Webhook Hub',
    });
    expect(resolveModuleUrl('chat-gateway', '/providers')).toBe('http://localhost:3200/providers');
    expect(alignLoopbackUrl('https://gateway.example.com/api/sso/finish')).toBe(
      'https://gateway.example.com/api/sso/finish',
    );
  });

  test('accepts only handoff URLs on the peer trusted origin', () => {
    expect(
      isTrustedHandoffUrl('https://hub.example.com/api/sso/consume', 'https://hub.example.com'),
    ).toBe(true);
    expect(
      isTrustedHandoffUrl('/api/sso/consume', 'https://hub.example.com', 'https://hub.example.com'),
    ).toBe(true);
    expect(
      isTrustedHandoffUrl(
        '/api/sso/consume',
        'https://hub.example.com',
        'https://evil.example.com',
      ),
    ).toBe(false);
    expect(isTrustedHandoffUrl('https://evil.example.com/steal', 'https://hub.example.com')).toBe(
      false,
    );
    expect(
      isTrustedHandoffUrl(
        '//evil.example.com/steal',
        'https://hub.example.com',
        'https://hub.example.com',
      ),
    ).toBe(false);
    expect(isTrustedHandoffUrl('javascript:alert(1)', 'https://hub.example.com')).toBe(false);
  });

  test('projects directory peers into localized switcher links', () => {
    const t = createTranslator('zh-CN');
    const links = toModuleLinks(
      {
        self: { ...PEER, id: 'webhook-hub', url: 'http://127.0.0.1:3001' },
        peers: [
          PEER,
          {
            id: 'custom-node',
            label: 'Custom Node',
            url: 'https://node.example.com',
            adminUrl: 'https://node.example.com',
            source: 'pair',
            status: 'unknown',
          },
        ],
      },
      t,
    );

    expect(links.map((link) => link.label)).toEqual([
      'Webhook Hub',
      'Mail Collector',
      'Custom Node',
    ]);
    expect(links[1]).toMatchObject({
      href: 'http://127.0.0.1:3100',
      status: 'online',
      source: 'env',
    });
    expect(toModuleLinks(null, t)).toEqual([]);
  });

  test('switcher marks reachability and exposes connection management', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="light">
        <ModuleSwitcher
          variant="list"
          currentModuleId="webhook-hub"
          onManageModules={() => {}}
          modules={[
            {
              id: 'webhook-hub',
              label: 'Webhook Hub',
              href: 'http://localhost:3001',
              status: 'online',
            },
            {
              id: 'chat-gateway',
              label: 'Chat Gateway',
              href: 'https://gateway.example.com',
              status: 'offline',
              source: 'pair',
            },
          ]}
        />
      </MgUiProvider>,
    );

    expect(html).toContain('aria-current="page"');
    expect(html).toContain('https://gateway.example.com');
    expect(html).toContain('Online');
    expect(html).toContain('Offline');
    expect(html).toContain('Remote');
    expect(html).toContain('Manage module connections');
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('in a new window');
    expect(html).toContain('This module is offline and cannot be opened');
  });

  test('switcher labels modules reached through a shared hub', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="light">
        <ModuleSwitcher
          variant="list"
          currentModuleId="mail-collector"
          modules={[
            {
              id: 'mail-collector',
              label: 'Mail Collector',
              href: 'http://localhost:3100/',
              status: 'online',
            },
            {
              id: 'chat-gateway',
              label: 'Chat Gateway',
              href: 'http://localhost:3200/',
              viaLabel: 'Webhook Hub',
              status: 'unknown',
            },
          ]}
        />
      </MgUiProvider>,
    );

    expect(html).toContain('Via Webhook Hub');
    expect(html).toContain('http://localhost:3200/');
  });

  test('keeps connection management reachable when the directory is unavailable', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="light">
        <ModuleSwitcher
          variant="list"
          currentModuleId="webhook-hub"
          onManageModules={() => {}}
          modules={[]}
        />
      </MgUiProvider>,
    );
    expect(html).toContain('Module connections');
    expect(html).toContain('Manage module connections');
  });
});

describe('module navigation handoff failures', () => {
  function installWindow(origin: string): string[] {
    const assigned: string[] = [];
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: {
          origin,
          assign: (url: string) => {
            assigned.push(url);
          },
        },
      },
    });
    return assigned;
  }

  function installRemotePeer(): void {
    setModuleDirectory({
      self: { ...PEER, id: 'webhook-hub', url: 'http://127.0.0.1:3001' },
      peers: [
        {
          ...PEER,
          id: 'chat-gateway',
          url: 'https://gateway.example.com',
          adminUrl: 'https://gateway.example.com',
          source: 'pair',
          status: 'offline',
        },
      ],
    });
    setModuleNavigationGuard(() => true);
  }

  test('keeps the current page and reports offline targets instead of redirecting to login', async () => {
    const assigned = installWindow('http://127.0.0.1:3001');
    installRemotePeer();
    stubFetch(() => jsonResponse({ ok: false, error: 'gateway offline' }, 502));
    const failures: ModuleNavigationFailure[] = [];
    setModuleNavigationErrorHandler((failure) => failures.push(failure));

    openModule('chat-gateway', '/channels');
    await Bun.sleep(5);

    expect(assigned).toEqual([]);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.peer.id).toBe('chat-gateway');
    expect(failures[0]?.path).toBe('/channels');
  });

  test('blocks handoff URLs outside the trusted target origin', async () => {
    installWindow('http://127.0.0.1:3001');
    installRemotePeer();
    stubFetch(() =>
      jsonResponse({ ok: true, url: 'https://evil.example.com/steal', code: 'code-1' }),
    );
    const failures: ModuleNavigationFailure[] = [];
    setModuleNavigationErrorHandler((failure) => failures.push(failure));

    openModule('chat-gateway');
    await Bun.sleep(5);

    expect(failures).toHaveLength(1);
    expect(failures[0]?.cause).toBeInstanceOf(UntrustedModuleHandoffError);
  });

  test('reports a blocked popup before requesting an SSO grant', () => {
    installWindow('http://127.0.0.1:3001');
    installRemotePeer();
    Object.defineProperty(window, 'open', { value: () => null });
    const failures: ModuleNavigationFailure[] = [];
    setModuleNavigationErrorHandler((failure) => failures.push(failure));
    const calls = stubFetch(() => jsonResponse({ ok: false }));
    openModule('chat-gateway', '/', '_blank');
    expect(failures[0]?.cause).toEqual(new Error('Popup blocked'));
    expect(calls).toHaveLength(0);
  });

  test('navigates to a module reached through the shared hub', async () => {
    installWindow('http://127.0.0.1:3100');
    setModuleDirectory({
      self: { ...PEER, id: 'mail-collector', url: 'http://127.0.0.1:3100' },
      peers: [
        {
          ...PEER,
          id: 'webhook-hub',
          url: 'http://127.0.0.1:3001',
          adminUrl: 'http://127.0.0.1:3001',
          source: 'env',
          status: 'online',
        },
      ],
      mediated: [
        {
          id: 'chat-gateway',
          url: 'https://gateway.example.com',
          adminUrl: 'https://gateway.example.com',
          via: 'webhook-hub',
        },
      ],
    });
    setModuleNavigationGuard(() => true);
    const code = 'x'.repeat(43);
    const calls = stubFetch(() =>
      jsonResponse({ ok: true, url: 'https://gateway.example.com/api/sso/finish', code }),
    );
    const failures: ModuleNavigationFailure[] = [];
    setModuleNavigationErrorHandler((failure) => failures.push(failure));

    openModule('chat-gateway', '/channels');
    await Bun.sleep(5);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/api/sso/start');
    expect(calls[0]?.init?.body).toBe(
      JSON.stringify({ target: 'chat-gateway', path: '/channels' }),
    );
    expect(failures).toEqual([]);
  });
});

describe('federation directory client', () => {
  test('syncs before reading the snapshot and forwards the abort signal', async () => {
    const controller = new AbortController();
    const calls = stubFetch((url) =>
      url.endsWith('/sync')
        ? jsonResponse({ ok: true })
        : jsonResponse({
            ok: true,
            self: { ...PEER, id: 'webhook-hub', url: 'http://127.0.0.1:3001' },
            peers: [PEER],
          }),
    );

    await fetchModuleDirectory(true, { signal: controller.signal });

    expect(calls.map((call) => call.url)).toEqual([
      '/api/federation/sync',
      '/api/federation/directory',
    ]);
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.init?.signal).toBe(controller.signal);
    expect(calls[1]?.init?.signal).toBe(controller.signal);
  });

  test('loads self and peers with status, source and browser admin URLs', async () => {
    stubFetch(() =>
      jsonResponse({
        ok: true,
        self: { ...PEER, id: 'webhook-hub', url: 'http://127.0.0.1:3001' },
        peers: [
          PEER,
          {
            id: 'chat-gateway',
            url: 'https://gateway.example.com',
            adminUrl: 'https://gateway.example.com/admin',
            source: 'pair',
            status: 'offline',
            latencyMs: 42,
            pairedAt: '2026-12-12T08:00:00.000Z',
          },
        ],
        localDefaultsAvailable: true,
        updatedAt: '2026-12-14T08:00:00.000Z',
      }),
    );

    const directory = await fetchModuleDirectory();
    expect(directory.self.id).toBe('webhook-hub');
    expect(directory.self.status).toBe('online');
    expect(directory.localDefaultsAvailable).toBe(true);
    expect(directory.peers[0]).toMatchObject({ id: 'mail-collector', source: 'env' });
    expect(directory.peers[1]).toMatchObject({
      adminUrl: 'https://gateway.example.com/admin',
      source: 'pair',
      status: 'offline',
      latencyMs: 42,
    });
  });

  test('loads one-hop mediated navigation hints without treating them as trusted peers', async () => {
    stubFetch(() =>
      jsonResponse({
        ok: true,
        self: { ...PEER, id: 'mail-collector', url: 'http://127.0.0.1:3100' },
        peers: [{ ...PEER, id: 'webhook-hub', url: 'http://127.0.0.1:3001' }],
        mediated: [
          null,
          {
            id: 'chat-gateway',
            url: 'https://gateway.example.com',
            adminUrl: 'https://gateway.example.com',
            via: 'webhook-hub',
            source: 'pair',
          },
          { id: 'broken' },
        ],
      }),
    );

    const directory = await fetchModuleDirectory();
    expect(directory.peers.map((peer) => peer.id)).toEqual(['webhook-hub']);
    expect(directory.mediated?.[0]).toMatchObject({
      id: 'chat-gateway',
      via: 'webhook-hub',
      status: 'unknown',
    });
    expect(directory.mediated?.[0]?.source).toBeUndefined();
  });

  test('surfaces session failures with their HTTP status', async () => {
    stubFetch(() => jsonResponse({ ok: false, error: 'Unauthorized' }, 401));
    const failure = await fetchModuleDirectory().catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(ModuleDirectoryError);
    expect(failure).toMatchObject({ status: 401, message: 'Unauthorized' });
  });

  test('uses the inviter address carried by the one-time code', async () => {
    const calls = stubFetch((url) =>
      url.endsWith('/invites')
        ? jsonResponse({
            ok: true,
            invite: {
              code: 'INV-123',
              expiresAt: '2026-12-14T12:15:00.000Z',
              url: 'http://127.0.0.1:3100',
              adminUrl: 'http://localhost:3100',
            },
          })
        : jsonResponse({
            ok: true,
            peer: {
              ...PEER,
              id: 'chat-gateway',
              source: 'pair',
              status: 'online',
            },
          }),
    );

    const invite = await createPairingInvite();
    expect(invite).toMatchObject({ code: 'INV-123', adminUrl: 'http://localhost:3100' });

    const { peer } = await pairWithInvite(invite.code);
    expect(peer).toMatchObject({ id: 'chat-gateway', source: 'pair' });
    expect(calls[1]?.url).toBe('/api/federation/pair');
    expect(calls[1]?.init?.body).toBe(
      JSON.stringify({
        code: 'INV-123',
      }),
    );
  });

  test('restores local defaults through the admin API', async () => {
    const calls = stubFetch(() => jsonResponse({ ok: true }));
    await restoreLocalDefaults();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/api/federation/restore-local');
    expect(calls[0]?.init?.method).toBe('POST');
  });

  test('rejects a restore response that is not ok', async () => {
    stubFetch(() => jsonResponse({ ok: false }));
    const failure = await restoreLocalDefaults().catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(ModuleDirectoryError);
    expect(failure).toMatchObject({ message: 'Local defaults were not restored' });
  });

  test('revokes trust and reports whether the remote acknowledged', async () => {
    const calls = stubFetch(() =>
      jsonResponse({ ok: true, revokedId: 'chat-gateway', remoteNotified: false }),
    );
    const result = await revokeModulePeer('chat-gateway');
    expect(result).toEqual({ revokedId: 'chat-gateway', remoteNotified: false });
    expect(calls[0]?.url).toBe('/api/federation/peers/chat-gateway/revoke');
    expect(calls[0]?.init?.method).toBe('POST');
  });

  test('returns the SSO handoff code without putting it in a URL', async () => {
    const calls = stubFetch(() =>
      jsonResponse({ ok: true, url: 'https://hub.example.com/api/sso/consume', code: 'one-time' }),
    );
    const handoff = await requestSsoHandoff('webhook-hub', '/sources');
    expect(handoff).toEqual({
      url: 'https://hub.example.com/api/sso/consume',
      code: 'one-time',
    });
    expect(calls[0]?.url).toBe('/api/sso/start');
    expect(calls[0]?.init?.body).toBe(
      JSON.stringify({
        target: 'webhook-hub',
        path: '/sources',
      }),
    );
  });

  test('global logout reports unreachable peers', async () => {
    stubFetch(() => jsonResponse({ ok: true, unreachable: ['chat-gateway', 7] }));
    expect(await signOutEverywhere()).toEqual({ unreachable: ['chat-gateway'] });
  });
});
