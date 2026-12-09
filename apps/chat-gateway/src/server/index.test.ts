import { describe, expect, it } from 'bun:test';
import { healthPayloadSchema } from '@mg/shared';
import { createChatGatewayApp } from './index';

describe('chat-gateway skeleton server', () => {
  it('returns schema-valid health payload on GET /api/health', async () => {
    const app = createChatGatewayApp();
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    const body = healthPayloadSchema.parse(await res.json());
    expect(body.service).toBe('chat-gateway');
  });
});
