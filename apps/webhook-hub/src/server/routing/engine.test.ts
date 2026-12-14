import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import { RegexDetector } from '../redaction/regex-detector';
import {
  deterministicDispatchId,
  matchRoutingRules,
  matchRoutingRulesOnAiFailure,
  matchesStaticConditions,
  renderRulePush,
  resolveRoutingAiPolicy,
} from './engine';
import type { AiPatch } from '../ai/types';
import { routingRuleInputSchema, type RoutingConditions, type RoutingRule } from './types';

function makeRule(
  overrides: Partial<RoutingRule> & { conditions?: RoutingConditions } = {},
): RoutingRule {
  const parsed = routingRuleInputSchema.parse({
    name: overrides.name ?? 'Rule',
    targetChannelAlias: overrides.targetChannelAlias ?? 'alerts',
    messageTemplate: overrides.messageTemplate ?? '{{event.title}}\n{{event.content}}',
    ...overrides,
  });
  return {
    id: overrides.id ?? 'rule-1',
    ...parsed,
    conditions: parsed.conditions,
    createdAt: overrides.createdAt ?? '2026-12-11T00:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-11T00:00:00.000Z',
  };
}

function makeEvent(overrides: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-1',
    idempotencyKey: 'idem-1',
    sourceType: 'sms',
    sourceKey: 'android-sms',
    occurredAt: '2026-12-11T01:00:00.000Z',
    receivedAt: '2026-12-11T01:00:01.000Z',
    sender: { address: 'bank@example.test', name: 'Bank' },
    title: 'Login alert',
    content: 'Your verification code is 654321',
    tags: [],
    metadata: {},
    ...overrides,
  });
}

const aiPatch: AiPatch = {
  shouldNotify: true,
  urgency: 'high',
  category: 'otp',
  summary: 'Verification code',
  reason: 'time-sensitive',
  tags: ['otp'],
};

describe('routing condition matcher', () => {
  it('matches source, sender, title and content conditions', () => {
    const event = makeEvent();
    const conditions: RoutingConditions = {
      sourceKeys: ['android-sms'],
      sourceTypes: ['sms'],
      sender: { mode: 'contains', value: 'bank', caseSensitive: false },
      title: { mode: 'equals', value: 'Login alert', caseSensitive: false },
      content: { mode: 'regex', value: 'code\\s+is\\s+\\d{6}', caseSensitive: false },
    };
    expect(matchesStaticConditions(event, conditions)).toBe(true);
    expect(
      matchesStaticConditions(event, {
        content: { mode: 'contains', value: 'no-such-text', caseSensitive: false },
      }),
    ).toBe(false);
    expect(matchesStaticConditions(event, { sourceKeys: ['other-source'] })).toBe(false);
  });

  it('routes internal mail by mailbox id only for trusted internal events', () => {
    const event = makeEvent({
      sourceType: 'email',
      sourceKey: 'mail-collector',
      metadata: { accountId: 'mailbox-work' },
    });
    expect(matchesStaticConditions(event, { mailboxIds: ['mailbox-work'] })).toBe(false);
    expect(
      matchesStaticConditions(event, { mailboxIds: ['mailbox-work'] }, { internal: true }),
    ).toBe(true);
    expect(
      matchesStaticConditions(event, { mailboxIds: ['mailbox-personal'] }, { internal: true }),
    ).toBe(false);
    expect(
      matchesStaticConditions(
        event,
        { sourceKeys: ['mail-collector'], mailboxIds: ['mailbox-work'] },
        { internal: true },
      ),
    ).toBe(true);
    expect(
      matchesStaticConditions(makeEvent(), { mailboxIds: ['mailbox-work'] }, { internal: true }),
    ).toBe(false);
    expect(
      matchesStaticConditions(makeEvent({ metadata: { accountId: 'mailbox-work' } }), {
        mailboxIds: ['mailbox-work'],
      }),
    ).toBe(false);
  });

  it('evaluates AI conditions against the triage patch', () => {
    const event = makeEvent();
    const rule = makeRule({
      conditions: { aiCategories: ['OTP'], aiUrgencies: ['high'], aiShouldNotify: true },
    });
    expect(matchRoutingRules([rule], event, aiPatch)).toHaveLength(1);
    expect(matchRoutingRules([rule], event, { ...aiPatch, category: 'noise' })).toHaveLength(0);
    expect(matchRoutingRules([rule], event, { ...aiPatch, shouldNotify: false })).toHaveLength(0);
    expect(matchRoutingRules([rule], event, undefined)).toHaveLength(0);
  });

  it('honors priority order and stop-on-match', () => {
    const event = makeEvent();
    const first = makeRule({ id: 'first', priority: 10, stopOnMatch: true });
    const second = makeRule({ id: 'second', priority: 20, stopOnMatch: false });
    expect(matchRoutingRules([first, second], event, aiPatch).map((rule) => rule.id)).toEqual([
      'first',
    ]);

    const continuing = { ...first, stopOnMatch: false };
    expect(matchRoutingRules([continuing, second], event, aiPatch).map((rule) => rule.id)).toEqual([
      'first',
      'second',
    ]);
  });

  it('matches every static candidate on the AI failure path', () => {
    const rules = [
      makeRule({ id: 'a', stopOnMatch: false }),
      makeRule({ id: 'b', stopOnMatch: true }),
      makeRule({ id: 'c' }),
    ];
    expect(matchRoutingRulesOnAiFailure(rules).map((rule) => rule.id)).toEqual(['a', 'b']);
  });

  it('resolves one policy: force_on > inherit > all-fast-path', () => {
    const inherit = makeRule({ id: 'inherit', aiPolicy: 'inherit' });
    const fast = makeRule({ id: 'fast', aiPolicy: 'skip_fast_path' });
    const forced = makeRule({ id: 'forced', aiPolicy: 'force_on' });
    expect(resolveRoutingAiPolicy([])).toBe('skip_fast_path');
    expect(resolveRoutingAiPolicy([fast])).toBe('skip_fast_path');
    expect(resolveRoutingAiPolicy([fast, inherit])).toBe('inherit');
    expect(resolveRoutingAiPolicy([inherit, forced])).toBe('force_on');
  });
});

describe('routing template renderer', () => {
  it('renders restored AI values and masks push content when requested', () => {
    const event = makeEvent();
    const rule = makeRule({
      messageTemplate: '{{event.title}}: {{ai.summary}}',
    });
    const rendered = renderRulePush(
      rule,
      event,
      { ...aiPatch, summary: 'OTP 654321' },
      {
        detector: new RegexDetector([]),
      },
    );
    expect(rendered.content).toBe('Login alert: OTP 654321');
    expect(rendered.urgency).toBe('high');

    const detector = new RegexDetector([
      {
        id: 'otp-rule',
        key: 'otp-rule',
        name: 'OTP',
        description: '',
        category: 'custom',
        placeholderType: 'OTP',
        pattern: '\\d{6}',
        flags: 'g',
        validator: 'none',
        captureGroup: 0,
        enabled: true,
        builtIn: false,
        sortOrder: 0,
        createdAt: '2026-12-11T00:00:00.000Z',
        updatedAt: '2026-12-11T00:00:00.000Z',
      },
    ]);
    const masked = renderRulePush(
      { ...rule, maskPushContent: true },
      event,
      { ...aiPatch, summary: 'OTP 654321' },
      { detector },
    );
    expect(masked.content).not.toContain('654321');
    expect(masked.content).toContain('{{OTP_');
  });

  it('derives stable dispatch ids per event and channel', () => {
    const first = deterministicDispatchId('idem-1', 'alerts');
    expect(first).toHaveLength(32);
    expect(deterministicDispatchId('idem-1', 'alerts')).toBe(first);
    expect(deterministicDispatchId('idem-1', 'other')).not.toBe(first);
    expect(deterministicDispatchId('idem-2', 'alerts')).not.toBe(first);
  });
});
