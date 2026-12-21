import { describe, expect, it } from 'bun:test';
import type { GatewayDeliveryStatusItem } from '@mg/shared';
import { deriveMessageOutcome } from '../../src/audit/delivery-status';
import type { AuditRoutingStage } from '../../src/audit/types';

function makeJob(overrides: Partial<GatewayDeliveryStatusItem> = {}): GatewayDeliveryStatusItem {
  return {
    id: 'job-1',
    dispatchId: 'disp-1',
    eventId: 'evt-1',
    channelAlias: 'tg-me',
    bindingId: 'bind-1',
    providerAccountId: 'bot-1',
    providerAccountName: 'TG Bot',
    providerType: 'telegram',
    targetType: 'chat',
    targetId: '123456',
    targetLabel: 'Me',
    status: 'delivered',
    attemptCount: 1,
    maxAttempts: 5,
    nextAttemptAt: 0,
    lastError: null,
    lastErrorCode: null,
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:01.000Z',
    deliveredAt: '2026-12-16T00:00:01.000Z',
    ...overrides,
  };
}

const baseRouting: AuditRoutingStage = {
  suppressed: false,
  matchedRules: [],
  routes: [
    {
      ruleId: 'rule-1',
      ruleName: 'Forward',
      channelAlias: 'tg-me',
      status: 'dispatched',
      dispatchId: 'disp-1',
      acceptedCount: 1,
      deduplicatedCount: 0,
    },
  ],
};

describe('deriveMessageOutcome 8-state unification', () => {
  it('maps unrouted, suppressed, deduplicated, dropped, and dispatch_failed accurately', () => {
    expect(
      deriveMessageOutcome(
        'unrouted',
        { suppressed: false, matchedRules: [], routes: [] },
        { ok: true, deliveries: [] },
      ),
    ).toMatchObject({ outcome: 'collected_only' });

    expect(
      deriveMessageOutcome(
        'suppressed',
        {
          suppressed: true,
          suppressionReason: 'source_notifications_paused',
          matchedRules: [],
          routes: [],
        },
        { ok: true, deliveries: [] },
      ),
    ).toMatchObject({ outcome: 'ignored', reason: 'source_notifications_paused' });

    for (const refined of [
      'ignored_topic',
      'ai_should_notify_false',
      'ai_urgency_filtered',
      'ai_category_filtered',
      'ai_condition_filtered',
    ] as const) {
      expect(
        deriveMessageOutcome(
          refined,
          {
            suppressed: true,
            suppressionReason: refined,
            matchedRules: [],
            routes: [],
          },
          { ok: true, deliveries: [] },
        ),
      ).toMatchObject({ outcome: 'ignored', reason: refined });
    }

    expect(
      deriveMessageOutcome(
        'deduplicated',
        { suppressed: false, matchedRules: [], routes: [] },
        { ok: true, deliveries: [] },
      ),
    ).toMatchObject({ outcome: 'ignored', reason: 'mail_duplicate' });

    expect(
      deriveMessageOutcome(
        'dropped',
        {
          suppressed: false,
          matchedRules: [],
          routes: [
            {
              ruleId: 'r1',
              ruleName: 'R1',
              channelAlias: 'tg',
              status: 'dropped',
              reason: 'ai_unavailable_paused',
            },
          ],
        },
        { ok: true, deliveries: [] },
      ),
    ).toMatchObject({ outcome: 'ignored', reason: 'ai_unavailable_paused' });

    expect(
      deriveMessageOutcome(
        'dispatch_failed',
        {
          suppressed: false,
          matchedRules: [],
          routes: [
            {
              ruleId: 'r1',
              ruleName: 'R1',
              channelAlias: 'tg',
              status: 'failed',
              reason: 'timeout',
            },
          ],
        },
        { ok: true, deliveries: [] },
      ),
    ).toMatchObject({ outcome: 'failed', reason: 'timeout', failedCount: 1 });
  });

  it('keeps Hub 202 acceptance (pending/processing) as dispatched, NEVER delivered', () => {
    expect(
      deriveMessageOutcome('dispatched', baseRouting, {
        ok: true,
        deliveries: [makeJob({ status: 'pending', deliveredAt: null })],
      }),
    ).toMatchObject({ outcome: 'dispatched', pendingCount: 1, deliveredCount: 0 });

    expect(
      deriveMessageOutcome('dispatched', baseRouting, {
        ok: true,
        deliveries: [makeJob({ status: 'processing', deliveredAt: null })],
      }),
    ).toMatchObject({ outcome: 'dispatched', pendingCount: 1, deliveredCount: 0 });
  });

  it('reports delivered, partial_delivered, retrying, failed, and result_unavailable', () => {
    expect(
      deriveMessageOutcome('dispatched', baseRouting, {
        ok: true,
        deliveries: [makeJob({ status: 'delivered' })],
      }),
    ).toMatchObject({ outcome: 'delivered', deliveredCount: 1, totalTargets: 1 });

    expect(
      deriveMessageOutcome('dispatched', baseRouting, {
        ok: true,
        deliveries: [
          makeJob({ id: 'j1', status: 'delivered' }),
          makeJob({ id: 'j2', status: 'dead_letter', lastErrorCode: 'TARGET_REJECTED' }),
        ],
      }),
    ).toMatchObject({
      outcome: 'partial_delivered',
      deliveredCount: 1,
      failedCount: 1,
      totalTargets: 2,
    });

    expect(
      deriveMessageOutcome('dispatched', baseRouting, {
        ok: true,
        deliveries: [
          makeJob({ id: 'j1', status: 'delivered' }),
          makeJob({ id: 'j2', status: 'retrying' }),
        ],
      }),
    ).toMatchObject({ outcome: 'retrying', retryingCount: 1, deliveredCount: 1 });

    expect(
      deriveMessageOutcome('dispatched', baseRouting, {
        ok: true,
        deliveries: [makeJob({ status: 'dead_letter', lastErrorCode: 'AUTH_INVALID' })],
      }),
    ).toMatchObject({ outcome: 'failed', reason: 'AUTH_INVALID', failedCount: 1 });

    expect(
      deriveMessageOutcome('dispatched', baseRouting, {
        ok: false,
        offline: true,
        error: 'ECONNREFUSED',
      }),
    ).toMatchObject({ outcome: 'result_unavailable', reason: 'gateway_offline' });

    // Missing/expired Gateway job records on accepted dispatch -> result_unavailable
    expect(
      deriveMessageOutcome('dispatched', baseRouting, { ok: true, deliveries: [] }),
    ).toMatchObject({ outcome: 'result_unavailable', reason: 'gateway_records_missing' });
  });
});
