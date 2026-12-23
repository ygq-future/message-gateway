import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import {
  deterministicDispatchId,
  matchRoutingRules,
  matchRoutingRulesOnAiFailure,
  matchesStaticConditions,
  renderRulePush,
  resolveRoutingAiPolicy,
  selectRoutes,
} from '../../src/routing/engine';
import type { AiPatch } from '../../src/ai/types';
import {
  routingRuleInputSchema,
  type RoutingConditions,
  type RoutingRule,
} from '../../src/routing/types';

function makeRule(
  overrides: Partial<RoutingRule> & { conditions?: RoutingConditions } = {},
): RoutingRule {
  const parsed = routingRuleInputSchema.parse({
    name: overrides.name ?? 'Rule',
    targetChannelAlias: overrides.targetChannelAlias ?? 'alerts',
    mode: overrides.mode ?? (overrides.aiPolicy === 'skip_fast_path' ? 'direct' : 'ai_organize'),
    messageTemplate: overrides.messageTemplate ?? '{{event.title}}\n{{event.content}}',
    ...overrides,
  });
  return {
    id: overrides.id ?? 'rule-1',
    ...parsed,
    conditions: parsed.conditions,
    ...(overrides.aiFailureFallbackExplicit !== undefined
      ? { aiFailureFallbackExplicit: overrides.aiFailureFallbackExplicit }
      : {}),
    version: overrides.version ?? 1,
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
  title: 'Verification code',
  summary: 'Verification code',
  keyPoints: [],
  actions: [],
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

  it('matches either selected source while enforcing mailbox trust and remaining filters', () => {
    const mail = makeEvent({
      sourceType: 'email',
      sourceKey: 'mail-collector',
      metadata: { accountId: 'work' },
    });
    const hook = makeEvent({ sourceKey: 'repo' });
    const existing = { sourceKeys: ['repo'], mailboxIds: ['work'] };
    expect(matchesStaticConditions(hook, existing)).toBe(false);
    expect(matchesStaticConditions(mail, existing, { internal: true })).toBe(false);
    const selected: RoutingConditions = { ...existing, sourceMatch: 'any' };
    expect(matchesStaticConditions(hook, selected)).toBe(true);
    expect(matchesStaticConditions(mail, selected, { internal: true })).toBe(true);
    expect(matchesStaticConditions(mail, selected)).toBe(false);
    expect(
      matchesStaticConditions(
        makeEvent({ sourceKey: 'other', metadata: { accountId: 'work' } }),
        selected,
      ),
    ).toBe(false);
    expect(
      matchesStaticConditions(
        mail,
        { ...selected, sourceKeys: ['mail-collector', 'repo'], mailboxIds: ['other'] },
        { internal: true },
      ),
    ).toBe(false);
    expect(matchesStaticConditions(hook, { ...selected, sourceTypes: ['email'] })).toBe(false);
    // Plan A webhook format sub-categories:
    const jsonHook = makeEvent({
      sourceType: 'webhook',
      metadata: { adapterType: 'generic_json' },
    });
    const smsHook = makeEvent({
      sourceType: 'sms',
      metadata: { adapterType: 'android_income_sms_gateway_webhook' },
    });
    expect(matchesStaticConditions(jsonHook, { sourceTypes: ['webhook'] })).toBe(true);
    expect(matchesStaticConditions(smsHook, { sourceTypes: ['webhook'] })).toBe(true);
    expect(matchesStaticConditions(mail, { sourceTypes: ['webhook'] }, { internal: true })).toBe(
      false,
    );
    expect(
      matchesStaticConditions(jsonHook, {
        sourceTypes: ['webhook'],
        adapterTypes: ['generic_json'],
      }),
    ).toBe(true);
    expect(
      matchesStaticConditions(smsHook, {
        sourceTypes: ['webhook'],
        adapterTypes: ['generic_json'],
      }),
    ).toBe(false);
    // Selecting email AND webhook(json) matches all emails OR json webhooks.
    expect(
      matchesStaticConditions(
        mail,
        { sourceTypes: ['email', 'webhook'], adapterTypes: ['generic_json'] },
        { internal: true },
      ),
    ).toBe(true);
    expect(
      matchesStaticConditions(smsHook, {
        sourceTypes: ['email', 'webhook'],
        adapterTypes: ['generic_json'],
      }),
    ).toBe(false);
    // Legacy sms-only filter continues matching android SMS forwarder events.
    expect(matchesStaticConditions(smsHook, { sourceTypes: ['sms'] })).toBe(true);
    expect(matchesStaticConditions(jsonHook, { sourceTypes: ['sms'] })).toBe(false);
    expect(
      matchesStaticConditions(
        mail,
        { ...selected, title: { mode: 'equals', value: 'different', caseSensitive: true } },
        { internal: true },
      ),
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

  it('matches legacy category aliases against canonical AI categories', () => {
    const event = makeEvent();
    const legacy = makeRule({ conditions: { aiCategories: ['OTP'] } });
    expect(matchRoutingRules([legacy], event, aiPatch)).toHaveLength(1);
    expect(
      matchRoutingRules([legacy], event, { ...aiPatch, category: 'verification' }),
    ).toHaveLength(1);
    expect(matchRoutingRules([legacy], event, { ...aiPatch, category: 'finance' })).toHaveLength(0);

    // A canonical rule also matches an old model that still answers with the alias.
    const canonical = makeRule({ conditions: { aiCategories: ['marketing'] } });
    expect(matchRoutingRules([canonical], event, { ...aiPatch, category: 'promo' })).toHaveLength(
      1,
    );
    expect(
      matchRoutingRules([canonical], event, { ...aiPatch, category: '营销推广' }),
    ).toHaveLength(1);

    const excluded = makeRule({
      mode: 'ai_filter',
      conditions: { aiExcludedCategories: ['营销'] },
    });
    expect(
      selectRoutes([excluded], event, 'ok', { ...aiPatch, category: 'marketing' })
        .suppressionReason,
    ).toBe('ai_category_filtered');
  });

  it('never treats an unknown legacy category as "other"', () => {
    const event = makeEvent();
    const otherRule = makeRule({ conditions: { aiCategories: ['other'] } });
    expect(
      matchRoutingRules([otherRule], event, { ...aiPatch, category: 'unclassified-thing' }),
    ).toHaveLength(0);
    expect(matchRoutingRules([otherRule], event, { ...aiPatch, category: 'other' })).toHaveLength(
      1,
    );

    // The same text still matches itself, so an untouched legacy rule keeps its behaviour.
    const exact = makeRule({ conditions: { aiCategories: ['unclassified-thing'] } });
    expect(
      matchRoutingRules([exact], event, { ...aiPatch, category: 'unclassified-thing' }),
    ).toHaveLength(1);
    expect(matchRoutingRules([exact], event, { ...aiPatch, category: 'other' })).toHaveLength(0);

    const excludeOther = makeRule({
      mode: 'ai_filter',
      conditions: { aiExcludedCategories: ['other'] },
    });
    expect(
      selectRoutes([excludeOther], event, 'ok', { ...aiPatch, category: 'unclassified-thing' })
        .suppressed,
    ).toBe(false);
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

  it('never skips AI for an organizing rule and skips it for a direct rule', () => {
    expect(resolveRoutingAiPolicy([makeRule({ id: 'organize', mode: 'ai_organize' })])).toBe(
      'inherit',
    );
    expect(resolveRoutingAiPolicy([makeRule({ id: 'filter', mode: 'ai_filter' })])).toBe('inherit');
    expect(resolveRoutingAiPolicy([makeRule({ id: 'direct', mode: 'direct' })])).toBe(
      'skip_fast_path',
    );
    expect(
      resolveRoutingAiPolicy([
        makeRule({ id: 'direct', mode: 'direct' }),
        makeRule({ id: 'organize', mode: 'ai_organize' }),
      ]),
    ).toBe('inherit');
    // A direct rule whose own conditions are AI-derived cannot be evaluated without a patch.
    expect(
      resolveRoutingAiPolicy([
        makeRule({ id: 'direct-ai', mode: 'direct', conditions: { aiUrgencies: ['high'] } }),
      ]),
    ).toBe('inherit');
  });
});

describe('route selection', () => {
  const notNoteworthy: AiPatch = { ...aiPatch, shouldNotify: false };

  it('lets only ai_filter rules silence the event', () => {
    const filter = makeRule({ id: 'filter', mode: 'ai_filter' });
    const organize = makeRule({ id: 'organize', mode: 'ai_organize' });
    const direct = makeRule({ id: 'direct', mode: 'direct' });

    expect(selectRoutes([filter], makeEvent(), 'ok', notNoteworthy)).toEqual({
      suppressed: true,
      suppressionReason: 'ai_should_notify_false',
      matchedRules: [],
    });
    expect(selectRoutes([organize], makeEvent(), 'ok', notNoteworthy).suppressed).toBe(false);
    expect(selectRoutes([direct], makeEvent(), 'ok', notNoteworthy).suppressed).toBe(false);
    expect(selectRoutes([organize, filter], makeEvent(), 'ok', notNoteworthy).suppressed).toBe(
      false,
    );
  });

  it('filters low urgency and excluded categories while honoring explicit urgency choices', () => {
    const filter = makeRule({
      mode: 'ai_filter',
      conditions: { aiExcludedCategories: ['Social'] },
    });
    const low = { ...aiPatch, urgency: 'low' as const };
    expect(selectRoutes([filter], makeEvent(), 'ok', low).suppressionReason).toBe(
      'ai_urgency_filtered',
    );
    expect(
      selectRoutes([filter], makeEvent(), 'ok', { ...aiPatch, category: 'social' })
        .suppressionReason,
    ).toBe('ai_category_filtered');
    const allow = makeRule({ mode: 'ai_filter', conditions: { aiUrgencies: ['low'] } });
    expect(selectRoutes([filter, allow], makeEvent(), 'ok', low).matchedRules).toEqual([allow]);
    expect(
      selectRoutes([filter], makeEvent(), 'ok', { ...aiPatch, urgency: 'normal' }).matchedRules,
    ).toEqual([filter]);
  });

  it('reports post-rule AI condition mismatches instead of treating them as unmatched', () => {
    const organize = makeRule({
      id: 'organize-finance',
      mode: 'ai_organize',
      conditions: { aiCategories: ['finance'] },
    });
    expect(selectRoutes([organize], makeEvent(), 'ok', aiPatch)).toEqual({
      suppressed: true,
      suppressionReason: 'ai_category_filtered',
      matchedRules: [],
    });
    const urgent = makeRule({
      id: 'urgent-only',
      mode: 'ai_organize',
      conditions: { aiUrgencies: ['critical'] },
    });
    expect(selectRoutes([urgent], makeEvent(), 'ok', aiPatch)).toEqual({
      suppressed: true,
      suppressionReason: 'ai_urgency_filtered',
      matchedRules: [],
    });

    const requiresFalse = makeRule({
      id: 'requires-false',
      mode: 'ai_organize',
      conditions: { aiShouldNotify: false },
    });
    expect(selectRoutes([requiresFalse], makeEvent(), 'ok', aiPatch)).toEqual({
      suppressed: true,
      suppressionReason: 'ai_condition_filtered',
      matchedRules: [],
    });
    // The model agreeing with the explicit condition still matches.
    expect(selectRoutes([requiresFalse], makeEvent(), 'ok', notNoteworthy).matchedRules).toEqual([
      requiresFalse,
    ]);
  });

  it('still delivers through a lower-priority organizing rule when the filter declines', () => {
    const filter = makeRule({
      id: 'filter',
      mode: 'ai_filter',
      priority: 10,
      stopOnMatch: false,
    });
    const organize = makeRule({ id: 'organize', mode: 'ai_organize', priority: 20 });

    const selected = selectRoutes([filter, organize], makeEvent(), 'ok', notNoteworthy);
    expect(selected.matchedRules.map((rule) => rule.id)).toEqual(['organize']);
    expect(selected.suppressed).toBe(false);
  });

  it('returns the first post-rule filter reason only when no rule delivers', () => {
    const first = makeRule({
      id: 'first-filter',
      priority: 10,
      mode: 'ai_filter',
      conditions: { aiExcludedCategories: ['otp'] },
    });
    const second = makeRule({
      id: 'second-filter',
      priority: 20,
      mode: 'ai_organize',
      conditions: { aiUrgencies: ['critical'] },
    });
    const selected = selectRoutes([first, second], makeEvent(), 'ok', aiPatch);
    expect(selected).toEqual({
      suppressed: true,
      suppressionReason: 'ai_category_filtered',
      matchedRules: [],
    });

    const direct = makeRule({ id: 'direct', mode: 'direct' });
    const mixed = selectRoutes([first, direct], makeEvent(), 'ok', aiPatch);
    expect(mixed.suppressed).toBe(false);
    expect(mixed.matchedRules.map((rule) => rule.id)).toEqual(['direct']);
  });

  it('falls back to every static candidate when AI failed, and honors shouldNotify: true', () => {
    const rules = [
      makeRule({ id: 'a', stopOnMatch: false, aiFailureFallback: 'forward_original' }),
      makeRule({ id: 'b', aiFailureFallback: 'forward_original' }),
    ];
    expect(selectRoutes(rules, makeEvent(), 'failed', undefined).matchedRules).toHaveLength(2);
    const organized = selectRoutes(rules, makeEvent(), 'ok', aiPatch);
    expect(organized.matchedRules.map((rule) => rule.id)).toEqual(['a', 'b']);
    expect(organized.suppressed).toBe(false);
  });
});

describe('routing template renderer', () => {
  it('renders restored AI values verbatim into the outbound push', () => {
    const event = makeEvent();
    const rule = makeRule({
      messageTemplate: '{{event.title}}: {{ai.summary}}',
    });
    const rendered = renderRulePush(rule, event, { ...aiPatch, summary: 'OTP 654321' }, {});
    expect(rendered.content).toBe('Login alert: OTP 654321');
    expect(rendered.urgency).toBe('high');
  });

  it('derives stable dispatch ids per event and channel', () => {
    const first = deterministicDispatchId('idem-1', 'alerts');
    expect(first).toHaveLength(32);
    expect(deterministicDispatchId('idem-1', 'alerts')).toBe(first);
    expect(deterministicDispatchId('idem-1', 'other')).not.toBe(first);
    expect(deterministicDispatchId('idem-2', 'alerts')).not.toBe(first);
  });
});

import { resolveRuleDeliveryAction } from '../../src/routing/engine';

describe('golden corpus routing & AI fail-safe invariants', () => {
  it('enforces aiExcludedCategories on ai_organize and preserves combined include + exclude semantics', () => {
    const organizeExclude = makeRule({
      mode: 'ai_organize',
      conditions: { aiCategories: ['work', 'finance', 'promo'], aiExcludedCategories: ['promo'] },
    });
    expect(
      selectRoutes([organizeExclude], makeEvent(), 'ok', { ...aiPatch, category: 'finance' })
        .matchedRules,
    ).toHaveLength(1);
    expect(
      selectRoutes([organizeExclude], makeEvent(), 'ok', { ...aiPatch, category: 'promo' })
        .matchedRules,
    ).toHaveLength(0);
  });

  it('respects stopOnMatch order vs continueMatching across mutually exclusive rules', () => {
    const smsHigh = makeRule({
      id: 'sms-high',
      priority: 10,
      stopOnMatch: false,
      mode: 'ai_filter',
      conditions: { sourceTypes: ['sms'], aiUrgencies: ['high', 'critical'] },
    });
    const smsAll = makeRule({
      id: 'sms-all',
      priority: 20,
      stopOnMatch: true,
      mode: 'direct',
      conditions: { sourceTypes: ['sms'] },
    });
    const emailOnly = makeRule({
      id: 'email-only',
      priority: 5,
      stopOnMatch: true,
      mode: 'direct',
      conditions: { sourceTypes: ['email'] },
    });
    const matched = selectRoutes(
      [emailOnly, smsHigh, smsAll],
      makeEvent(),
      'ok',
      aiPatch,
    ).matchedRules;
    expect(matched.map((r) => r.id)).toEqual(['sms-high', 'sms-all']);
  });

  it('forwards the original by default on AI failure while respecting explicit pause and drop', () => {
    const defaultForward = makeRule({
      mode: 'ai_filter',
      aiFailureFallback: 'forward_original',
      aiFailureFallbackExplicit: false,
    });
    expect(resolveRuleDeliveryAction(defaultForward, false)).toBe('fallback_original');

    const explicitPause = makeRule({
      mode: 'ai_filter',
      aiFailureFallback: 'pause',
      aiFailureFallbackExplicit: true,
    });
    expect(resolveRuleDeliveryAction(explicitPause, false)).toBe('pause');

    const explicitDrop = makeRule({
      mode: 'ai_filter',
      aiFailureFallback: 'drop',
      aiFailureFallbackExplicit: true,
    });
    expect(resolveRuleDeliveryAction(explicitDrop, false)).toBe('drop');

    const directRule = makeRule({
      mode: 'direct',
      aiPolicy: 'skip_fast_path',
      contentPreset: 'original',
    });
    expect(resolveRuleDeliveryAction(directRule, false)).toBe('dispatch');
  });
});
