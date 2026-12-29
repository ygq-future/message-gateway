import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import { routingRuleInputSchema } from '../../src/routing/types';
import { createRoutingRule } from '../../src/routing/store';
import { dedupKeys } from '../../src/db/schema';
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
      dispatch: (req) => ({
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
        generation: 0,
      });

      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error('expected ok');
      expect(res.status).toBe('accepted');
      expect(res.hubOutcome).toMatchObject({
        status: 'dispatched',
        routes: [{ channelAlias: 'ops', status: 'dispatched', acceptedCount: 1 }],
      });
      expect(res.hubOutcome?.auditId).toBeTruthy();

      // Same generation is deduplicated without re-running the pipeline, recovering the
      // existing terminal outcome instead of dropping it.
      const dup = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(event),
        generation: 0,
      });
      expect(dup).toMatchObject({ ok: true, status: 'deduplicated' });
      if (dup.ok) {
        expect(dup.hubOutcome).toMatchObject({
          status: 'dispatched',
          auditId: res.hubOutcome?.auditId,
        });
      }

      // Higher replay generation re-runs the pipeline cleanly.
      const replay = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(event),
        generation: 1,
      });
      expect(replay.ok).toBe(true);
      if (replay.ok) {
        expect(replay.status).toBe('accepted');
        expect(replay.hubOutcome?.status).toBe('dispatched');
      }
    } finally {
      runtime.close();
    }
  });

  it('returns deduplicated hubOutcome when a second mailbox receives the same email body', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const first = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(makeMailEvent()),
        generation: 0,
      });
      expect(first.ok).toBe(true);
      if (first.ok) expect(first.status).toBe('accepted');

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
        generation: 0,
      });
      expect(second.ok).toBe(true);
      if (second.ok) {
        expect(second.status).toBe('deduplicated');
        expect(second.hubOutcome).toMatchObject({
          status: 'deduplicated',
          reason: 'duplicate_mail_body',
        });
      }
    } finally {
      runtime.close();
    }
  });

  it('reclaims an orphaned dedup key left by an interrupted run and processes the email', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const event = makeMailEvent();
      runtime.db.db
        .insert(dedupKeys)
        .values({
          sourceKey: `internal:${event.sourceKey}`,
          dedupKey: `${event.idempotencyKey}#0`,
          expiresAt: NOW_MS + 300_000,
          createdAt: NOW_MS - 10_000,
        })
        .run();

      const res = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(event),
        generation: 0,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error('expected ok');
      expect(res.status).toBe('accepted');
      expect(res.hubOutcome?.auditId).toBeTruthy();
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
        generation: 0,
      });
      expect(failed).toMatchObject({ ok: false, retryable: true });

      shouldFail = false;
      const retried = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(event),
        generation: 0,
      });
      expect(retried).toMatchObject({ ok: true, status: 'accepted' });
    } finally {
      runtime.close();
    }
  });

  it('bypasses mail body dedup and dispatches fresh push jobs for full IMAP replays without altering claims', async () => {
    const dispatchedIds: string[] = [];
    const gateway = createFakeChatGatewayPort({
      dispatch: (req) => {
        dispatchedIds.push(req.dispatchId);
        return {
          ok: true,
          dispatchId: req.dispatchId,
          channelAlias: req.channelAlias,
          acceptedCount: 1,
          deduplicatedCount: 0,
          deliveries: [],
        };
      },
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

      const original = makeMailEvent();
      const first = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(original),
        generation: 0,
      });
      expect(first).toMatchObject({ ok: true, status: 'accepted' });

      const replayedEvent = makeMailEvent({
        eventId: 'evt-mail-replay-1',
        idempotencyKey: `${original.idempotencyKey}:replay:run-1`,
        metadata: {
          ...original.metadata,
          replay: true,
          replayedFromEventId: original.eventId,
        },
      });
      const replayed = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(replayedEvent),
        generation: 0,
      });
      expect(replayed.ok).toBe(true);
      if (replayed.ok) {
        expect(replayed.status).toBe('accepted');
        expect(replayed.hubOutcome?.status).toBe('dispatched');
      }
      expect(dispatchedIds).toHaveLength(2);
      expect(dispatchedIds[1]).not.toBe(dispatchedIds[0]);

      // Subsequent normal duplicate from another mailbox is still caught by the original claim.
      const normalDup = await runtime.ingestMailEvent({
        rawBody: JSON.stringify(
          makeMailEvent({
            eventId: 'evt-mail-dup-2',
            idempotencyKey: 'mail:acct2:INBOX:1:2',
            metadata: {
              ...original.metadata,
              accountId: 'acct-2',
            },
          }),
        ),
        generation: 0,
      });
      expect(normalDup).toMatchObject({ ok: true, status: 'deduplicated' });
    } finally {
      runtime.close();
    }
  });
});
