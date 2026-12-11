import { describe, expect, it } from 'bun:test';
import { healthPayloadSchema } from '@mg/shared';
import { createTestAdminApp, createTestPublicApp, createTestRuntime } from './testing';

describe('webhook-hub dual-port isolation', () => {
  it('public :3000 exposes only /health and /hooks/:sourceKey', async () => {
    const runtime = createTestRuntime();
    try {
      const publicApp = createTestPublicApp(runtime);

      const healthRes = await publicApp.request('/health');
      expect(healthRes.status).toBe(200);
      const body = healthPayloadSchema.parse(await healthRes.json());
      expect(body.service).toBe('webhook-hub-public');

      for (const path of ['/api/health', '/api/sources', '/internal/v1/events', '/']) {
        const res = await publicApp.request(path, {
          method: path === '/internal/v1/events' ? 'POST' : 'GET',
        });
        expect(res.status).toBe(404);
      }

      const unknownHookRes = await publicApp.request('/hooks/not-found', { method: 'POST' });
      expect(unknownHookRes.status).toBe(404);
    } finally {
      runtime.close();
    }
  });

  it('admin :3001 exposes /api/health but requires session or bearer auth elsewhere', async () => {
    const runtime = createTestRuntime();
    try {
      const adminApp = createTestAdminApp(runtime);

      const healthRes = await adminApp.request('/api/health');
      expect(healthRes.status).toBe(200);
      const body = healthPayloadSchema.parse(await healthRes.json());
      expect(body.service).toBe('webhook-hub');

      const sourcesRes = await adminApp.request('/api/sources');
      expect(sourcesRes.status).toBe(401);

      const internalRes = await adminApp.request('/internal/v1/events', { method: 'POST' });
      expect(internalRes.status).toBe(401);
    } finally {
      runtime.close();
    }
  });
});
