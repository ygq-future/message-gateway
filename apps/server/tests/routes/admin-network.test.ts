import { describe, expect, it } from 'bun:test';
import type { NetworkInterfaceAddress } from '../../src/network';
import { adminCookieHeader, createTestAdminApp, createTestRuntime } from '../testing';

const NOW_MS = 1_700_000_000_000;

const ETHERNET: NetworkInterfaceAddress = {
  name: 'Ethernet',
  address: '192.168.1.108',
};

const MESH: NetworkInterfaceAddress = {
  name: 'sheepyu-msi',
  address: '10.1.1.2',
};

interface NetworkEnvelope {
  ok: true;
  network: {
    mode: string;
    port: number;
    bindHost: string;
    publicBaseUrl: string;
    interfaceName: string | null;
    address: string | null;
    customBindHost: string | null;
    stale: boolean;
    staleReason: string | null;
    externalBaseUrl: string | null;
    adminPort: number;
    interfaces: NetworkInterfaceAddress[];
  };
}

async function readErrorCode(response: Response): Promise<string | undefined> {
  const payload: unknown = await response.json();
  if (payload && typeof payload === 'object' && 'code' in payload) {
    return typeof payload.code === 'string' ? payload.code : undefined;
  }
  return undefined;
}

function headers(): Record<string, string> {
  return {
    'content-type': 'application/json',
    cookie: adminCookieHeader(NOW_MS),
  };
}

describe('ingress network admin API', () => {
  it('requires a session and defaults the public ingress to loopback', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      networkInterfaces: () => [ETHERNET],
    });
    try {
      const app = createTestAdminApp(runtime);

      const unauthorized = await app.request('/api/network');
      expect(unauthorized.status).toBe(401);

      const res = await app.request('/api/network', { headers: headers() });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as NetworkEnvelope;
      expect(payload.network.mode).toBe('loopback');
      expect(payload.network.bindHost).toBe('127.0.0.1');
      expect(payload.network.publicBaseUrl).toBe('http://127.0.0.1:3000');
      expect(payload.network.adminPort).toBe(3001);
      expect(payload.network.interfaces).toEqual([ETHERNET]);
    } finally {
      runtime.close();
    }
  });

  it('persists an explicit NIC selection and updates the advertised URL', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      networkInterfaces: () => [ETHERNET],
    });
    try {
      const app = createTestAdminApp(runtime);

      const res = await app.request('/api/network', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({
          mode: 'lan',
          port: 4000,
          interfaceName: 'Ethernet',
          address: ETHERNET.address,
          externalBaseUrl: null,
        }),
      });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as NetworkEnvelope;
      expect(payload.network.mode).toBe('lan');
      expect(payload.network.bindHost).toBe(ETHERNET.address);
      expect(payload.network.publicBaseUrl).toBe('http://192.168.1.108:4000');
      expect(payload.network.adminPort).toBe(3001);
      expect(payload.network.stale).toBe(false);

      const reloaded = await app.request('/api/network', { headers: headers() });
      const reloadedPayload = (await reloaded.json()) as NetworkEnvelope;
      expect(reloadedPayload.network.mode).toBe('lan');
      expect(reloadedPayload.network.interfaceName).toBe('Ethernet');
      expect(reloadedPayload.network.port).toBe(4000);
    } finally {
      runtime.close();
    }
  });

  it('binds a point-to-point/VPN NIC address without any client filtering', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      networkInterfaces: () => [MESH],
    });
    try {
      const app = createTestAdminApp(runtime);

      const res = await app.request('/api/network', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({
          mode: 'lan',
          port: 3000,
          interfaceName: MESH.name,
          address: MESH.address,
        }),
      });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as NetworkEnvelope;
      expect(payload.network.bindHost).toBe('10.1.1.2');
      expect(payload.network.publicBaseUrl).toBe('http://10.1.1.2:3000');
      expect(payload.network.interfaces).toEqual([MESH]);
    } finally {
      runtime.close();
    }
  });

  it('binds all IPv4 addresses while advertising a real interface address', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      networkInterfaces: () => [ETHERNET],
    });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/network', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ mode: 'all', port: 3100 }),
      });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as NetworkEnvelope;
      expect(payload.network.mode).toBe('all');
      expect(payload.network.bindHost).toBe('0.0.0.0');
      expect(payload.network.publicBaseUrl).toBe('http://192.168.1.108:3100');
      expect(payload.network.adminPort).toBe(3001);
    } finally {
      runtime.close();
    }
  });

  it('reports a stale NIC and falls back to loopback without exposing a broken address', async () => {
    let interfaces: NetworkInterfaceAddress[] = [ETHERNET];
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      networkInterfaces: () => interfaces,
    });
    try {
      const app = createTestAdminApp(runtime);
      await app.request('/api/network', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({
          mode: 'lan',
          port: 3000,
          interfaceName: 'Ethernet',
          address: ETHERNET.address,
        }),
      });

      interfaces = [];
      const res = await app.request('/api/network', { headers: headers() });
      const payload = (await res.json()) as NetworkEnvelope;
      expect(payload.network.stale).toBe(true);
      expect(payload.network.staleReason).toBe('interface_missing');
      expect(payload.network.bindHost).toBe('127.0.0.1');
      expect(payload.network.publicBaseUrl).toBe('http://127.0.0.1:3000');
      expect(payload.network.interfaces).toEqual([]);
    } finally {
      runtime.close();
    }
  });

  it('rejects unavailable NICs, invalid external URLs and invalid ports', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      networkInterfaces: () => [ETHERNET],
    });
    try {
      const app = createTestAdminApp(runtime);

      const staleRes = await app.request('/api/network', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({
          mode: 'lan',
          port: 3000,
          interfaceName: 'Ethernet',
          address: '192.168.1.99',
        }),
      });
      expect(staleRes.status).toBe(409);
      expect(await readErrorCode(staleRes)).toBe('interface_unavailable');

      const urlRes = await app.request('/api/network', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({
          mode: 'all',
          port: 3000,
          externalBaseUrl: 'ftp://example.com',
        }),
      });
      expect(urlRes.status).toBe(400);

      const portRes = await app.request('/api/network', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ mode: 'loopback', port: 70000 }),
      });
      expect(portRes.status).toBe(400);
    } finally {
      runtime.close();
    }
  });

  it('accepts a custom bind host with an external reverse-proxy URL', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      networkInterfaces: () => [ETHERNET],
    });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/network', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({
          mode: 'custom',
          port: 3000,
          customBindHost: '0.0.0.0',
          externalBaseUrl: 'https://hub.example.com/ingress/',
        }),
      });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as NetworkEnvelope;
      expect(payload.network.mode).toBe('custom');
      expect(payload.network.customBindHost).toBe('0.0.0.0');
      expect(payload.network.bindHost).toBe('0.0.0.0');
      expect(payload.network.publicBaseUrl).toBe('https://hub.example.com/ingress');
      expect(payload.network.externalBaseUrl).toBe('https://hub.example.com/ingress');
    } finally {
      runtime.close();
    }
  });

  it('accepts an external reverse-proxy URL with the all-IPv4 bind', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      networkInterfaces: () => [ETHERNET],
    });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/network', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({
          mode: 'all',
          port: 3000,
          externalBaseUrl: 'https://hub.example.com/ingress/',
        }),
      });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as NetworkEnvelope;
      expect(payload.network.bindHost).toBe('0.0.0.0');
      expect(payload.network.publicBaseUrl).toBe('https://hub.example.com/ingress');
      expect(payload.network.externalBaseUrl).toBe('https://hub.example.com/ingress');
      expect(payload.network.adminPort).toBe(3001);
    } finally {
      runtime.close();
    }
  });
});
