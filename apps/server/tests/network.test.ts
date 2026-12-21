import { describe, expect, it } from 'bun:test';
import type { NetworkInterfaceInfo } from 'node:os';
import { openWebhookHubDatabase } from '../src/db';
import {
  buildIngressNetworkState,
  createIngressNetwork,
  isLoopbackAddress,
  isLoopbackBindHost,
  isWildcardBindHost,
  listNetworkInterfaces,
  type IngressBindTarget,
  type IngressNetworkSettings,
  type NetworkInterfaceAddress,
} from '../src/network';

const NOW_MS = 1_700_000_000_000;

const INTERFACES: NetworkInterfaceAddress[] = [
  { name: 'Ethernet', address: '192.168.1.108' },
  { name: 'Wi-Fi', address: '10.0.0.24' },
];

const LOOPBACK_SETTINGS: IngressNetworkSettings = {
  mode: 'loopback',
  port: 3000,
  interfaceName: null,
  address: null,
  customBindHost: null,
  externalBaseUrl: null,
};

function fakeInterfaces(
  rows: Record<string, Array<Partial<NetworkInterfaceInfo>>>,
): NodeJS.Dict<NetworkInterfaceInfo[]> {
  return Object.fromEntries(
    Object.entries(rows).map(([name, entries]) => [
      name,
      entries.map((entry) => ({
        address: '0.0.0.0',
        netmask: '255.255.255.0',
        family: 'IPv4',
        mac: '00:00:00:00:00:00',
        internal: false,
        cidr: null,
        ...entry,
      })) as NetworkInterfaceInfo[],
    ]),
  );
}

describe('ingress network addressing', () => {
  it('classifies loopback and wildcard bind hosts', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('192.168.1.2')).toBe(false);
    expect(isWildcardBindHost('0.0.0.0')).toBe(true);
    expect(isWildcardBindHost('::')).toBe(true);
    expect(isWildcardBindHost('127.0.0.1')).toBe(false);
    expect(isLoopbackBindHost('localhost')).toBe(true);
    expect(isLoopbackBindHost('127.0.0.2')).toBe(true);
    expect(isLoopbackBindHost('192.168.1.108')).toBe(false);
  });

  it('lists only usable IPv4 NIC addresses in a stable physical-first order', () => {
    const rows = listNetworkInterfaces(
      fakeInterfaces({
        Loopback: [{ address: '127.0.0.1', internal: true }],
        Ethernet: [{ address: '192.168.1.108' }],
        'Wi-Fi': [{ address: 'fe80::1', family: 'IPv6' }, { address: '10.0.0.24' }],
        'vEthernet (WSL)': [{ address: '172.28.0.1' }],
      }),
    );
    expect(rows).toEqual([
      { name: 'Ethernet', address: '192.168.1.108' },
      { name: 'Wi-Fi', address: '10.0.0.24' },
      { name: 'vEthernet (WSL)', address: '172.28.0.1' },
    ]);
  });
});

describe('ingress network state', () => {
  it('defaults to loopback and advertises the loopback URL', () => {
    const state = buildIngressNetworkState(LOOPBACK_SETTINGS, INTERFACES);
    expect(state.bindHost).toBe('127.0.0.1');
    expect(state.publicBaseUrl).toBe('http://127.0.0.1:3000');
    expect(state.stale).toBe(false);
    expect(state.selectedInterface).toBeNull();
  });

  it('binds exactly the selected NIC address and advertises that address', () => {
    const state = buildIngressNetworkState(
      {
        ...LOOPBACK_SETTINGS,
        mode: 'lan',
        interfaceName: 'Ethernet',
        address: '192.168.1.108',
      },
      INTERFACES,
    );
    expect(state.bindHost).toBe('192.168.1.108');
    expect(state.publicBaseUrl).toBe('http://192.168.1.108:3000');
    expect(state.selectedInterface).toEqual(INTERFACES[0]!);
    expect(state.stale).toBe(false);
  });

  it('binds the explicit all-IPv4 wildcard but advertises a real interface address', () => {
    const state = buildIngressNetworkState(
      { ...LOOPBACK_SETTINGS, mode: 'all', port: 3100 },
      INTERFACES,
    );
    expect(state.bindHost).toBe('0.0.0.0');
    expect(state.publicBaseUrl).toBe('http://192.168.1.108:3100');
    expect(state.stale).toBe(false);
  });

  it('falls back to loopback for the advertised URL when no NIC is available', () => {
    const state = buildIngressNetworkState({ ...LOOPBACK_SETTINGS, mode: 'all' }, []);
    expect(state.bindHost).toBe('0.0.0.0');
    expect(state.publicBaseUrl).toBe('http://127.0.0.1:3000');
  });

  it('keeps custom binds and advertises a real address for a wildcard bind', () => {
    const wildcard = buildIngressNetworkState(
      {
        ...LOOPBACK_SETTINGS,
        mode: 'custom',
        port: 3100,
        customBindHost: '0.0.0.0',
      },
      INTERFACES,
    );
    expect(wildcard.bindHost).toBe('0.0.0.0');
    expect(wildcard.publicBaseUrl).toBe('http://192.168.1.108:3100');

    const specific = buildIngressNetworkState(
      {
        ...LOOPBACK_SETTINGS,
        mode: 'custom',
        customBindHost: 'hooks.internal.example',
      },
      INTERFACES,
    );
    expect(specific.bindHost).toBe('hooks.internal.example');
    expect(specific.publicBaseUrl).toBe('http://hooks.internal.example:3000');
  });

  it('uses the external reverse-proxy URL in every non-loopback mode', () => {
    const lan = buildIngressNetworkState(
      {
        ...LOOPBACK_SETTINGS,
        mode: 'lan',
        interfaceName: 'Wi-Fi',
        address: '10.0.0.24',
        externalBaseUrl: 'https://hooks.example.com/ingress',
      },
      INTERFACES,
    );
    expect(lan.bindHost).toBe('10.0.0.24');
    expect(lan.publicBaseUrl).toBe('https://hooks.example.com/ingress');

    const all = buildIngressNetworkState(
      { ...LOOPBACK_SETTINGS, mode: 'all', externalBaseUrl: 'https://hooks.example.com' },
      INTERFACES,
    );
    expect(all.bindHost).toBe('0.0.0.0');
    expect(all.publicBaseUrl).toBe('https://hooks.example.com');
  });

  it('falls back to loopback with a stale-NIC warning when the address disappears', () => {
    const state = buildIngressNetworkState(
      {
        ...LOOPBACK_SETTINGS,
        mode: 'lan',
        interfaceName: 'Ethernet',
        address: '192.168.1.99',
      },
      INTERFACES,
    );
    expect(state.stale).toBe(true);
    expect(state.staleReason).toBe('address_changed');
    expect(state.bindHost).toBe('127.0.0.1');
    expect(state.publicBaseUrl).toBe('http://127.0.0.1:3000');

    const missing = buildIngressNetworkState(
      { ...state, interfaceName: 'Removed adapter' },
      INTERFACES,
    );
    expect(missing.staleReason).toBe('interface_missing');
  });

  it('flags a restart only when the applied bind differs from the effective target', () => {
    const settings = { ...LOOPBACK_SETTINGS, mode: 'all' as const, port: 3200 };
    expect(
      buildIngressNetworkState(settings, INTERFACES, { host: '0.0.0.0', port: 3200 })
        .restartRequired,
    ).toBe(false);
    expect(
      buildIngressNetworkState(settings, INTERFACES, { host: '127.0.0.1', port: 3200 })
        .restartRequired,
    ).toBe(true);
  });
});

describe('ingress network controller', () => {
  it('preserves a wildcard env bind as custom mode', () => {
    const db = openWebhookHubDatabase(':memory:');
    try {
      const network = createIngressNetwork({
        db,
        now: () => NOW_MS,
        interfaces: () => INTERFACES,
        defaultBind: { host: '0.0.0.0', port: 3000 },
      });
      expect(network.settings()).toMatchObject({ mode: 'custom', customBindHost: '0.0.0.0' });
      expect(network.startupBind()).toEqual({ host: '0.0.0.0', port: 3000 });
      expect(network.state().publicBaseUrl).toBe('http://192.168.1.108:3000');
    } finally {
      db.close();
    }
  });

  it('preserves a specific env bind as custom mode and keeps loopback default', () => {
    const db = openWebhookHubDatabase(':memory:');
    try {
      const specific = createIngressNetwork({
        db,
        now: () => NOW_MS,
        interfaces: () => INTERFACES,
        defaultBind: { host: '10.0.0.24', port: 3100 },
      });
      expect(specific.settings()).toMatchObject({
        mode: 'custom',
        customBindHost: '10.0.0.24',
      });
      expect(specific.startupBind()).toEqual({ host: '10.0.0.24', port: 3100 });

      const loopback = createIngressNetwork({
        db,
        now: () => NOW_MS,
        interfaces: () => INTERFACES,
        defaultBind: { host: 'localhost', port: 3200 },
      });
      expect(loopback.settings().mode).toBe('loopback');
      expect(loopback.startupBind()).toEqual({ host: '127.0.0.1', port: 3200 });
    } finally {
      db.close();
    }
  });

  it('reloads a persisted custom bind host and advertised address', async () => {
    const db = openWebhookHubDatabase(':memory:');
    try {
      const network = createIngressNetwork({
        db,
        now: () => NOW_MS,
        interfaces: () => INTERFACES,
      });
      await network.update({
        mode: 'custom',
        port: 3300,
        customBindHost: '0.0.0.0',
        externalBaseUrl: null,
      });

      const reloaded = createIngressNetwork({
        db,
        now: () => NOW_MS,
        interfaces: () => INTERFACES,
      });
      expect(reloaded.settings()).toMatchObject({
        mode: 'custom',
        port: 3300,
        customBindHost: '0.0.0.0',
      });
      expect(reloaded.startupBind()).toEqual({ host: '0.0.0.0', port: 3300 });
      expect(reloaded.state().publicBaseUrl).toBe('http://192.168.1.108:3300');
    } finally {
      db.close();
    }
  });

  it('validates against live NICs, persists settings and only rebinds when the target moves', async () => {
    const db = openWebhookHubDatabase(':memory:');
    const calls: IngressBindTarget[] = [];
    try {
      const network = createIngressNetwork({
        db,
        now: () => NOW_MS,
        interfaces: () => INTERFACES,
        applyBind: (target) => {
          calls.push(target);
          return Promise.resolve();
        },
      });
      network.markApplied({ host: '127.0.0.1', port: 3000 });

      const updated = await network.update({
        mode: 'lan',
        port: 3000,
        interfaceName: 'Wi-Fi',
        address: '10.0.0.24',
        externalBaseUrl: null,
      });
      expect(updated.bindHost).toBe('10.0.0.24');
      expect(updated.restartRequired).toBe(false);
      expect(calls).toEqual([{ host: '10.0.0.24', port: 3000 }]);

      await network.update({
        mode: 'lan',
        port: 3000,
        interfaceName: 'Wi-Fi',
        address: '10.0.0.24',
        externalBaseUrl: 'https://hooks.example.com',
      });
      expect(calls).toHaveLength(1);
      expect(network.state().publicBaseUrl).toBe('https://hooks.example.com');

      const reloaded = createIngressNetwork({
        db,
        now: () => NOW_MS,
        interfaces: () => INTERFACES,
      });
      expect(reloaded.settings().mode).toBe('lan');
      expect(reloaded.settings().address).toBe('10.0.0.24');
      expect(reloaded.state().publicBaseUrl).toBe('https://hooks.example.com');
    } finally {
      db.close();
    }
  });

  it('switches to the all-IPv4 wildcard and back to loopback', async () => {
    const db = openWebhookHubDatabase(':memory:');
    const calls: IngressBindTarget[] = [];
    try {
      const network = createIngressNetwork({
        db,
        now: () => NOW_MS,
        interfaces: () => INTERFACES,
        applyBind: (target) => {
          calls.push(target);
          return Promise.resolve();
        },
      });
      network.markApplied({ host: '127.0.0.1', port: 3000 });

      const all = await network.update({ mode: 'all', port: 3000 });
      expect(all.bindHost).toBe('0.0.0.0');
      expect(all.publicBaseUrl).toBe('http://192.168.1.108:3000');

      const loopback = await network.update({ mode: 'loopback', port: 3000 });
      expect(loopback.bindHost).toBe('127.0.0.1');
      expect(calls).toEqual([
        { host: '0.0.0.0', port: 3000 },
        { host: '127.0.0.1', port: 3000 },
      ]);
    } finally {
      db.close();
    }
  });

  it('serializes listener updates', async () => {
    const db = openWebhookHubDatabase(':memory:');
    const bind = Promise.withResolvers<void>();
    try {
      const network = createIngressNetwork({
        db,
        now: () => NOW_MS,
        interfaces: () => INTERFACES,
        applyBind: () => bind.promise,
      });
      network.markApplied({ host: '127.0.0.1', port: 3000 });
      const changing = network.update({
        mode: 'lan',
        port: 3000,
        interfaceName: 'Ethernet',
        address: '192.168.1.108',
      });
      const conflict = await network
        .update({ mode: 'loopback', port: 3001 })
        .catch((error: unknown) => error);
      expect(conflict).toMatchObject({ code: 'bind_failed' });
      bind.resolve();
      await changing;
      expect(network.state().bindHost).toBe('192.168.1.108');
    } finally {
      db.close();
    }
  });

  it('rejects unavailable NICs and never persists a failed rebind', async () => {
    const db = openWebhookHubDatabase(':memory:');
    try {
      const network = createIngressNetwork({
        db,
        now: () => NOW_MS,
        interfaces: () => INTERFACES,
        applyBind: () => Promise.reject(new Error('EADDRINUSE')),
      });
      network.markApplied({ host: '127.0.0.1', port: 3000 });

      const unavailableError = await network
        .update({
          mode: 'lan',
          port: 3000,
          interfaceName: 'Ethernet',
          address: '192.168.1.999',
        })
        .catch((err: unknown) => err);
      expect(unavailableError).toMatchObject({ code: 'interface_unavailable' });

      const bindError = await network
        .update({
          mode: 'lan',
          port: 3000,
          interfaceName: 'Ethernet',
          address: '192.168.1.108',
        })
        .catch((err: unknown) => err);
      expect(bindError).toMatchObject({ code: 'bind_failed' });

      expect(network.settings().mode).toBe('loopback');
      expect(network.state().bindHost).toBe('127.0.0.1');
    } finally {
      db.close();
    }
  });
});
