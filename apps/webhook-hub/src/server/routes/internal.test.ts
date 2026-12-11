import { describe, expect, it } from 'bun:test';
import { eventIngestResponseSchema } from '@mg/shared';
import type { Hono } from 'hono';
import { createTestAdminApp, createTestRuntime, TEST_INTERNAL_TOKEN } from '../testing';

const NOW_MS = 1_700_000_000_000;

const canonicalEvent = {
  schemaVersion: 1,
  eventId: 'evt-internal-1',
  idempotencyKey: 'internal-idem-1',
  sourceType: 'email',
  sourceKey: 'mail-account-1',
  occurredAt: '2026-12-11T01:00:00.000Z',
  receivedAt: '2026-12-11T01:00:01.000Z',
  sender: { address: 'sender@example.com' },
  title: 'Subject',
  content: 'Body',
  tags: ['email'],
  metadata: { uid: 9 },
};

function internalRequest(app: Hono, options?: { body?: string; token?: string }) {
  return app.request('/internal/v1/events', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${options?.token ?? TEST_INTERNAL_TOKEN}`,
    },
    body: options?.body ?? JSON.stringify(canonicalEvent),
  });
}

describe('internal event ingestion', () => {
  it('accepts a CanonicalEvent and deduplicates by idempotencyKey', async () => {
    let sinkCalls = 0;
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      onEvent: () => void (sinkCalls += 1),
    });
    try {
      const app = createTestAdminApp(runtime);

      const first = await internalRequest(app);
      expect(first.status).toBe(202);
      const firstPayload = eventIngestResponseSchema.parse(await first.json());
      expect(firstPayload.status).toBe('accepted');
      expect(sinkCalls).toBe(1);

      const second = await internalRequest(app);
      expect(second.status).toBe(200);
      const secondPayload = eventIngestResponseSchema.parse(await second.json());
      expect(secondPayload.status).toBe('deduplicated');
      expect(sinkCalls).toBe(1);
    } finally {
      runtime.close();
    }
  });

  it('requires the internal bearer token and a valid CanonicalEvent body', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const app = createTestAdminApp(runtime);

      const unauthorized = await internalRequest(app, { token: 'wrong-token' });
      expect(unauthorized.status).toBe(401);

      const invalidBody = await internalRequest(app, { body: '{"schemaVersion":1}' });
      expect(invalidBody.status).toBe(400);
    } finally {
      runtime.close();
    }
  });
});
