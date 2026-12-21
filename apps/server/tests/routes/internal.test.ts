import { describe, expect, it } from 'bun:test';
import { eventIngestResponseSchema } from '@mg/shared';
import type { WebhookHubRuntime } from '../../src/runtime';
import { createTestRuntime } from '../testing';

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

function internalRequest(runtime: WebhookHubRuntime, options?: { body?: string }) {
  return runtime.ingestMailEvent({
    rawBody: options?.body ?? JSON.stringify(canonicalEvent),
    contentType: 'application/json',
    headers: { 'content-type': 'application/json' },
    generation: 0,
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
      const first = await internalRequest(runtime);
      expect(first.status).toBe(202);
      const firstPayload = eventIngestResponseSchema.parse(first.body);
      expect(firstPayload.status).toBe('accepted');
      expect(sinkCalls).toBe(1);

      const second = await internalRequest(runtime);
      expect(second.status).toBe(200);
      const secondPayload = eventIngestResponseSchema.parse(second.body);
      expect(secondPayload.status).toBe('deduplicated');
      expect(sinkCalls).toBe(1);
    } finally {
      runtime.close();
    }
  });

  it('rejects invalid JSON and invalid CanonicalEvent payloads', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const invalidJson = await internalRequest(runtime, { body: 'not json' });
      expect(invalidJson.status).toBe(400);

      const invalidBody = await internalRequest(runtime, { body: '{"schemaVersion":1}' });
      expect(invalidBody.status).toBe(400);
    } finally {
      runtime.close();
    }
  });
});
