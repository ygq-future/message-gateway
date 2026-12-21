import { describe, expect, it } from 'bun:test';
import {
  canonicalEventSchema,
  eventIngestAcceptedResponseSchema,
  type CanonicalEvent,
} from '@mg/shared';
import { routingRuleInputSchema } from '../../src/routing/types';
import { createRoutingRule } from '../../src/routing/store';
import { createFakeChatGatewayPort, createTestRuntime } from '../testing';
import { resolveHubStatus } from '../../src/ingress/internal-mail';

const NOW_MS = Date.parse('2026-12-15T02:00:00.000Z');

function makeMailEvent(overrides: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-mail-1',
    idempotencyKey: 'mail:acct:INBOX:1:1',
    sourceType: 'email',
    sourceKey: 'mail-collector',
    occurredAt: '2026-12-15T01:59:00.000Z',
    receivedAt: '2026-12-15T02:00:00.000Z',
    sender: { address: 'alerts@example.com', name: 'Alerts' },
    title: 'Login code',
    content: 'Your verification code is 482913',
    tags: ['email'],
    metadata: {
      accountId: 'acct-1',
      bodyHashes: {
        exact: 'a'.repeat(64),
        normalized: 'b'.repeat(64),
        exactUnquoted: 'c'.repeat(64),
        normalizedUnquoted: 'd'.repeat(64),
      },
    },
    ...overrides,
  });
}

describe('resolveHubStatus', () => {
  it('maps dispatched, partial, failed, suppressed, deduplicated, and unrouted outcomes', () => {
    expect(
      resolveHubStatus('dispatched', [
        { channelAlias: 'ops', status: 'dispatched', acceptedCount: 1 },
      ]),
    ).toEqual({ status: 'dispatched', reason: null });

    expect(
      resolveHubStatus('dispatched', [
        { channelAlias: 'ops', status: 'dispatched', acceptedCount: 1 },
        { channelAlias: 'backup', status: 'failed', acceptedCount: 0, reason: 'timeout' },
      ]),
    ).toEqual({ status: 'partial', reason: '1 of 2 routes queued; 1 failed' });

    expect(
      resolveHubStatus('dispatch_failed', [
        { channelAlias: 'ops', status: 'failed', acceptedCount: 0, reason: 'down' },
      ]),
    ).toEqual({ status: 'failed', reason: 'down' });

    expect(resolveHubStatus('ai_urgency_filtered', [])).toEqual({
      status: 'suppressed',
      reason: 'ai_urgency_filtered',
    });

    expect(resolveHubStatus('deduplicated', [])).toEqual({
      status: 'deduplicated',
      reason: 'duplicate_mail_body',
    });

    expect(resolveHubStatus('unrouted', [])).toEqual({
      status: 'unrouted',
      reason: 'no_routing_rule_matched',
    });
  });
});

describe('ingestInternalMail direct in-process pipeline', () => {
  it('processes an email directly and returns the terminal hubOutcome in one turn', async () => {
    const gateway = createFakeChatGatewayPort({
      dispatch: (req) =>
        Promise.resolve({
          ok: true,
          dispatchId: req.dispatchId,
          channelAlias: req.channelAlias,
          acceptedCount: 1,
          deduplicatedCount: 0,
          deliveries: [],
        }),
    });
    const runtime = createTestRuntime({ now: () => NOW_MS, gateway });
    try {
      createRoutingRule(
        runtime.db,
        routingRuleInputSchema.parse({
          name: 'All Mail',
          mode: 'direct',
          targetChannelAliases: ['ops'],
          conditions: { sourceKeys: ['mail-collector'] },
        }),
        NOW_MS,
      );

      const event = makeMailEvent();
      const res = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(event),
        contentType: 'application/json',
        headers: { 'x-mg-dispatch-generation': '0' },
        generation: 0,
      });

      expect(res.status).toBe(202);
      const body = eventIngestAcceptedResponseSchema.parse(res.body);
      expect(body.status).toBe('accepted');
      expect(body.hubOutcome).toMatchObject({
        status: 'dispatched',
        routes: [{ channelAlias: 'ops', status: 'dispatched', acceptedCount: 1 }],
      });
      expect(body.hubOutcome?.auditId).toBeTruthy();

      // Same generation is deduplicated without re-running the pipeline.
      const dup = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(event),
        contentType: 'application/json',
        headers: { 'x-mg-dispatch-generation': '0' },
        generation: 0,
      });
      expect(dup.status).toBe(200);
      expect(eventIngestAcceptedResponseSchema.parse(dup.body).status).toBe('deduplicated');

      // Higher replay generation re-runs the pipeline cleanly.
      const replay = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(event),
        contentType: 'application/json',
        headers: { 'x-mg-dispatch-generation': '1' },
        generation: 1,
      });
      expect(replay.status).toBe(202);
      expect(eventIngestAcceptedResponseSchema.parse(replay.body).hubOutcome?.status).toBe(
        'dispatched',
      );
    } finally {
      runtime.close();
    }
  });

  it('returns deduplicated hubOutcome when a second mailbox receives the same email body', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const first = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(makeMailEvent()),
        contentType: 'application/json',
        headers: {},
        generation: 0,
      });
      expect(first.status).toBe(202);

      const second = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(
          makeMailEvent({
            eventId: 'evt-mail-2',
            idempotencyKey: 'mail:acct2:INBOX:1:2',
            metadata: {
              accountId: 'acct-2',
              bodyHashes: {
                exact: 'a'.repeat(64),
                normalized: 'b'.repeat(64),
                exactUnquoted: 'c'.repeat(64),
                normalizedUnquoted: 'd'.repeat(64),
              },
            },
          }),
        ),
        contentType: 'application/json',
        headers: {},
        generation: 0,
      });
      expect(second.status).toBe(200);
      const body = eventIngestAcceptedResponseSchema.parse(second.body);
      expect(body.status).toBe('deduplicated');
      expect(body.hubOutcome).toMatchObject({
        status: 'deduplicated',
        reason: 'duplicate_mail_body',
      });
    } finally {
      runtime.close();
    }
  });

  it('releases the dedup claim on failure so the outbox worker can retry the same generation', async () => {
    let shouldFail = true;
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      onEvent: () => {
        if (shouldFail) return Promise.reject(new Error('transient error'));
        return Promise.resolve();
      },
    });
    try {
      const event = makeMailEvent();
      const failed = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(event),
        contentType: 'application/json',
        headers: {},
        generation: 0,
      });
      expect(failed.status).toBe(500);

      shouldFail = false;
      const retried = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(event),
        contentType: 'application/json',
        headers: {},
        generation: 0,
      });
      expect(retried.status).toBe(202);
    } finally {
      runtime.close();
    }
  });
});
