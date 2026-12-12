import { afterEach, describe, expect, it } from 'bun:test';
import { healthPayloadSchema } from '@mg/shared';
import { createTestApp, createTestRuntime } from './testing';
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
});
