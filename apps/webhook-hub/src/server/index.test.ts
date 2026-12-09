import { describe, expect, it } from 'bun:test';
import { healthPayloadSchema } from '@mg/shared';
import { createWebhookHubAdminApp, createWebhookHubPublicApp } from './index';

describe('webhook-hub dual-port skeleton server', () => {
  it('exposes /health on public server and blocks /api/health (physical port isolation)', async () => {
    const publicApp = createWebhookHubPublicApp();

    const healthRes = await publicApp.request('/health');
    expect(healthRes.status).toBe(200);
    const body = healthPayloadSchema.parse(await healthRes.json());
    expect(body.service).toBe('webhook-hub-public');

    const adminLeakRes = await publicApp.request('/api/health');
    expect(adminLeakRes.status).toBe(404);
  });

  it('exposes /api/health on internal admin server', async () => {
    const adminApp = createWebhookHubAdminApp();
    const res = await adminApp.request('/api/health');
    expect(res.status).toBe(200);
    const body = healthPayloadSchema.parse(await res.json());
    expect(body.service).toBe('webhook-hub');
  });
});
