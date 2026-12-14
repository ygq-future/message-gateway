import { afterEach, describe, expect, it } from 'bun:test';
import { healthPayloadSchema } from '@mg/shared';
import { createMailCollectorBackend } from './index';
import { createTestSecrets, createTestApp, createTestRuntime } from './testing';
import type { MailCollectorRuntime } from './runtime';

const runtimes: MailCollectorRuntime[] = [];

afterEach(async () => {
  while (runtimes.length > 0) {
    const runtime = runtimes.pop();
    if (runtime) await runtime.close();
  }
});

describe('mail-collector server', () => {
  it('returns a schema-valid health payload on GET /api/health', async () => {
    const runtime = createTestRuntime();
    runtimes.push(runtime);
    const app = createTestApp(runtime);
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    const body = healthPayloadSchema.parse(await res.json());
    expect(body.service).toBe('mail-collector');
  });

  it('serves health without binding a console listener (dev mount seam)', async () => {
    const backend = createMailCollectorBackend({
      dbPath: ':memory:',
      secrets: createTestSecrets(),
      startWorkers: false,
      distRoot: ':memory:',
    });
    try {
      const res = await backend.fetch(new Request('http://127.0.0.1:3100/api/health'));
      expect(res.status).toBe(200);
      expect(healthPayloadSchema.parse(await res.json()).service).toBe('mail-collector');
    } finally {
      await backend.stop();
    }
  });

  it('prefers the paired Webhook Hub endpoint and token over manual settings', () => {
    const runtime = createTestRuntime({
      resolvePeer: (serviceId) =>
        serviceId === 'webhook-hub'
          ? { url: 'http://hub.test:3001/', token: 'peer-issued-token' }
          : undefined,
    });
    runtimes.push(runtime);
    expect(runtime.resolveHubConfig()).toEqual({
      baseUrl: 'http://hub.test:3001',
      token: 'peer-issued-token',
    });
  });

  it('falls back to stored/default Hub settings when no peer is paired', () => {
    const runtime = createTestRuntime({ hubBaseUrl: 'http://standalone.test:3001' });
    runtimes.push(runtime);
    const config = runtime.resolveHubConfig();
    expect(config.baseUrl).toBe('http://standalone.test:3001');
    expect(config.token.length).toBeGreaterThan(0);
  });
});
