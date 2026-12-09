import { describe, expect, it } from 'bun:test';
import { healthPayloadSchema } from '@mg/shared';
import { createMailCollectorApp } from './index';

describe('mail-collector skeleton server', () => {
  it('returns schema-valid health payload on GET /api/health', async () => {
    const app = createMailCollectorApp();
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    const body = healthPayloadSchema.parse(await res.json());
    expect(body.service).toBe('mail-collector');
  });
});
