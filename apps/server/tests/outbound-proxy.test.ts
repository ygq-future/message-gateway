import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FetchLike } from '../src/ai/types';
import {
  createOutboundFetch,
  isLocalOrPrivateHost,
  shouldProxyUrl,
  withOutboundProxy,
  type FetchWithProxyInit,
} from '../src/outbound-proxy';
import { createWebhookHubRuntime } from '../src/runtime';
import { setDefaultProxyUrl } from '../src/settings';
import { createFakeChatGatewayPort, createTestSecrets, readProxyFromInit } from './testing';

const PROXY = 'http://127.0.0.1:7890';

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

describe('outbound proxy routing', () => {
  it('classifies loopback, private and single-label hosts as local', () => {
    for (const host of [
      'localhost',
      'app.localhost',
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.1',
      '192.168.1.10',
      '169.254.1.1',
      '100.64.0.2',
      '::1',
      'fd00::1',
      'fe80::1',
      'gateway',
      'hub.internal',
    ]) {
      expect(isLocalOrPrivateHost(host)).toBe(true);
    }
    for (const host of ['ai.example.com', 'api.openai.com', 'huggingface.co', '8.8.8.8']) {
      expect(isLocalOrPrivateHost(host)).toBe(false);
    }
    for (const host of ['fc00.example', 'fd00.example', 'fe80.example']) {
      expect(isLocalOrPrivateHost(host)).toBe(false);
    }
    expect(isLocalOrPrivateHost('::ffff:7f00:1')).toBe(true);
    expect(isLocalOrPrivateHost('::ffff:127.0.0.1')).toBe(true);
  });

  it('classifies IPv6 literals without mistaking DNS names for ULA addresses', () => {
    expect(shouldProxyUrl('http://[::1]/')).toBe(false);
    expect(shouldProxyUrl('http://[fd00::1]/')).toBe(false);
    expect(shouldProxyUrl('http://[fe80::1]/')).toBe(false);
    expect(shouldProxyUrl('http://[::ffff:127.0.0.1]/')).toBe(false);
    expect(shouldProxyUrl('http://[::ffff:7f00:1]/')).toBe(false);
    expect(shouldProxyUrl('http://fc00.example/')).toBe(true);
    expect(shouldProxyUrl('http://fd00.example/')).toBe(true);
    expect(shouldProxyUrl('http://fe80.example/')).toBe(true);
    expect(shouldProxyUrl('http://[2001:4860:4860::8888]/')).toBe(true);
  });

  it('only proxies external http(s) URLs', () => {
    expect(shouldProxyUrl('https://api.openai.com/v1/chat/completions')).toBe(true);
    expect(shouldProxyUrl('http://127.0.0.1:3200/api')).toBe(false);
    expect(shouldProxyUrl('http://gateway.test/api')).toBe(true);
    expect(shouldProxyUrl('ftp://example.com/file')).toBe(false);
    expect(shouldProxyUrl('not a url')).toBe(false);
  });

  it('leaves init untouched without a proxy and adds Bun proxy otherwise', () => {
    const init = { method: 'POST' };
    expect(withOutboundProxy(init, null)).toBe(init);
    const proxied = withOutboundProxy(init, PROXY) as FetchWithProxyInit;
    expect(proxied.method).toBe('POST');
    expect(proxied.proxy).toBe(PROXY);
  });

  it('resolves the proxy per request and skips local endpoints', async () => {
    const calls: { url: string; proxy?: string }[] = [];
    const fetchImpl: FetchLike = (input, init) => {
      calls.push({
        url: requestUrl(input),
        proxy: readProxyFromInit(init),
      });
      return Promise.resolve(new Response('{}', { status: 200 }));
    };
    let proxy: string | null = null;
    const outboundFetch = createOutboundFetch({ fetchImpl, resolveProxyUrl: () => proxy });

    await outboundFetch('https://ai.example/v1/models');
    expect(calls[0]?.proxy).toBeUndefined();

    proxy = PROXY;
    await outboundFetch('https://ai.example/v1/models');
    await outboundFetch('http://127.0.0.1:11434/v1/models');
    expect(calls[1]?.proxy).toBe(PROXY);
    expect(calls[2]?.proxy).toBeUndefined();
  });
});

describe('runtime proxy wiring', () => {
  it('proxies external probes while the injected gateway port stays in-process', async () => {
    const calls: { url: string; proxy?: string }[] = [];
    let gatewayCalls = 0;
    const fetchImpl: FetchLike = (input, init) => {
      calls.push({
        url: requestUrl(input),
        proxy: readProxyFromInit(init),
      });
      return Promise.resolve(
        new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    };
    const gateway = createFakeChatGatewayPort({
      listChannels: () => {
        gatewayCalls += 1;
        return Promise.resolve({ channels: [], fetchedAt: 1, stale: false });
      },
    });
    const runtime = createWebhookHubRuntime({
      dbPath: ':memory:',
      secrets: createTestSecrets(),
      fetchImpl,
      gateway,
      disableAuditRetention: true,
    });
    try {
      setDefaultProxyUrl(runtime.db, PROXY);

      await runtime.outboundFetch('https://ai.example/v1/models');
      await runtime.outboundFetch('http://127.0.0.1:11434/v1/models');
      await runtime.gateway.listChannels({ force: true });

      expect(calls).toHaveLength(2);
      expect(calls[0]?.proxy).toBe(PROXY);
      expect(calls[1]?.proxy).toBeUndefined();
      expect(gatewayCalls).toBe(1);
    } finally {
      runtime.close();
    }
  });

  it('routes Guard model downloads through the global proxy', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'mg-hub-proxy-'));
    const calls: { url: string; proxy?: string }[] = [];
    const { promise: fetchStarted, resolve: markStarted } = Promise.withResolvers<void>();
    const fetchImpl: FetchLike = (input, init) => {
      calls.push({
        url: requestUrl(input),
        proxy: readProxyFromInit(init),
      });
      markStarted();
      return Promise.reject(new Error('blocked'));
    };
    const runtime = createWebhookHubRuntime({
      dbPath: ':memory:',
      secrets: { ...createTestSecrets(), dataDir },
      fetchImpl,
      disableAuditRetention: true,
    });
    try {
      setDefaultProxyUrl(runtime.db, PROXY);
      await runtime.guard.download();
      await fetchStarted;
      await runtime.guard.close();

      expect(calls[0]?.url).toContain('huggingface.co');
      expect(calls[0]?.proxy).toBe(PROXY);
    } finally {
      runtime.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
