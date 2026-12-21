import { describe, expect, it } from 'bun:test';
import { APP_VERSION, createHealthPayload, healthPayloadSchema } from './index';

describe('@mg/shared health & version contract', () => {
  it('exports a valid semver application version and builds a schema-valid health payload', () => {
    const payload = createHealthPayload('webhook-hub');
    const parsed = healthPayloadSchema.parse(payload);
    expect(parsed.version).toBe(APP_VERSION);
    expect(parsed.service).toBe('webhook-hub');
    expect(parsed.ok).toBe(true);
    expect(parsed.status).toBe('ok');
  });

  it('rejects malformed version strings in health payloads', () => {
    const result = healthPayloadSchema.safeParse({
      ok: true,
      service: 'chat-gateway',
      version: 'not-a-semver',
      status: 'ok',
    });
    expect(result.success).toBe(false);
  });
});
