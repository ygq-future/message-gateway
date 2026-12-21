import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { AiReadinessProvider } from '../../components/ai/ai-readiness';
import type { AiReadinessState, RoutingRule } from '../../api';
import { RoutingRuleForm } from './RoutingRuleForm';
import { RoutingTargetPicker } from './RoutingTargetPicker';
import { DEFAULT_MESSAGE_TEMPLATE } from '../../../../defaults';
import {
  applyRoutingModeChange,
  categoryFilterState,
  effectiveUrgencyLevels,
  hasNotifyCondition,
  ORDERED_URGENCIES,
  resolveCategoryFilterMode,
  switchCategoryFilterMode,
  urgencyLevelsFromMinimum,
} from './ai-filters';
import { buildConditions, toRoutingDraft } from './model';
import {
  applySourceRefToDraft,
  buildRoutingPageUrl,
  draftHasSourceConstraint,
  hasExplicitSourceChoice,
  parseRoutingDeepLink,
  parseRoutingSourceRef,
} from './selection';

const BASE_RULE: RoutingRule = {
  id: 'rule-1',
  name: 'Work mail',
  enabled: true,
  priority: 10,
  stopOnMatch: true,
  conditions: {},
  mode: 'ai_organize',
  contentPreset: 'smart',
  pushLocale: 'inherit',
  aiPolicy: 'inherit',
  aiFailureFallback: 'forward_original',
  aiFailureFallbackExplicit: true,
  targetChannelAlias: 'qq-work',
  targetChannelAliases: ['qq-work'],
  messageTemplate: DEFAULT_MESSAGE_TEMPLATE,
  version: 1,
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
};

const READY_AI: AiReadinessState = {
  ready: true,
  canEnableMaster: true,
  masterEnabled: true,
  reason: 'ready',
  totalProviderCount: 1,
  enabledProviderCount: 1,
  qualifiedProviderCount: 1,
  qualifiedProviderIds: ['p1'],
  untestedEnabledCount: 0,
  staleEnabledCount: 0,
  failedEnabledCount: 0,
  affectedRuleCount: 0,
  affectedRules: [],
};

describe('Routing deep links and source prefill', () => {
  it('parses source-page refs and encoded routing query params', () => {
    expect(parseRoutingSourceRef('mailbox:mbx-1')).toEqual({
      kind: 'mailbox',
      id: 'mbx-1',
      ref: 'mailbox:mbx-1',
    });
    expect(parseRoutingSourceRef('webhook:github')).toEqual({
      kind: 'webhook',
      key: 'github',
      ref: 'webhook:github',
    });
    expect(parseRoutingSourceRef(' webhook:repo:alerts ')).toEqual({
      kind: 'webhook',
      key: 'repo:alerts',
      ref: 'webhook:repo:alerts',
    });
    expect(parseRoutingSourceRef('mailbox:')).toBeNull();
    expect(parseRoutingSourceRef('source:github')).toBeNull();

    expect(parseRoutingDeepLink(`?sourceRef=${encodeURIComponent('webhook:github')}`)).toEqual({
      kind: 'source',
      sourceRef: 'webhook:github',
      source: { kind: 'webhook', key: 'github', ref: 'webhook:github' },
    });
    expect(parseRoutingDeepLink(`?sourceRef=${encodeURIComponent('mailbox:mbx-1')}`)).toEqual({
      kind: 'source',
      sourceRef: 'mailbox:mbx-1',
      source: { kind: 'mailbox', id: 'mbx-1', ref: 'mailbox:mbx-1' },
    });
    expect(parseRoutingDeepLink(`?ruleId=${encodeURIComponent('astrlink-guard:name')}`)).toEqual({
      kind: 'rule',
      ruleId: 'astrlink-guard:name',
    });
    // Existing-rule links take precedence over a stray sourceRef.
    expect(parseRoutingDeepLink('?sourceRef=webhook%3Agithub&ruleId=rule-1')).toEqual({
      kind: 'rule',
      ruleId: 'rule-1',
    });
    expect(parseRoutingDeepLink('?sourceRef=webhook%3A')).toBeNull();
    expect(parseRoutingDeepLink('?sourceRef=unknown%3Ax')).toBeNull();
    expect(parseRoutingDeepLink('')).toBeNull();
  });

  it('prefills a single source as a clean source constraint', () => {
    const base = toRoutingDraft(null, true);
    const webhook = applySourceRefToDraft(base, 'webhook:github');
    expect(webhook.sourceKeys).toBe('github');
    expect(webhook.mailboxIds).toEqual([]);
    expect(webhook.mode).toBe(base.mode);
    expect(draftHasSourceConstraint(webhook)).toBe(true);
    expect(hasExplicitSourceChoice(webhook, false)).toBe(true);

    const mailbox = applySourceRefToDraft(
      { ...base, sourceKeys: 'old', sourceTypes: ['email'] },
      'mailbox:mbx-1',
    );
    expect(mailbox.mailboxIds).toEqual(['mbx-1']);
    expect(mailbox.sourceKeys).toBe('');
    expect(mailbox.sourceTypes).toEqual([]);
    expect(applySourceRefToDraft(base, 'bad-ref')).toBe(base);
  });

  it('cleans deep-link params on close while preserving unrelated params and hash', () => {
    expect(buildRoutingPageUrl('/routing', '?ruleId=r1')).toBe('/routing');
    expect(buildRoutingPageUrl('/routing', '?sourceRef=webhook%3Agithub&tab=x')).toBe(
      '/routing?tab=x',
    );
    expect(buildRoutingPageUrl('/routing', '?sourceRef=a&ruleId=b', '#top')).toBe('/routing#top');
    expect(buildRoutingPageUrl('/routing', '')).toBe('/routing');
  });

  it('renders the prefilled new-rule source in the editor form', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AiReadinessProvider initialReadiness={READY_AI}>
          <RoutingRuleForm
            draft={applySourceRefToDraft(toRoutingDraft(null, true), 'webhook:github')}
            patch={() => {}}
            channels={[]}
            sources={[{ key: 'github', name: 'GitHub', sourceType: 'webhook' }]}
            isNewRule
            previewOptions={[]}
            previewAuditId=""
            onPreviewAuditChange={() => {}}
            onRunPreview={() => {}}
            previewing={false}
            preview={null}
            saving={false}
            error={null}
            onSubmit={() => {}}
            onClose={() => {}}
          />
        </AiReadinessProvider>
      </MgUiProvider>,
    );
    expect(html).toContain('GitHub');
    expect(html).toContain('选择邮箱或 Webhook');
  });
});

describe('RoutingTargetPicker selected target visibility', () => {
  const single: ChannelAliasSummary = {
    id: 'dest-personal',
    alias: 'tg-personal',
    displayName: 'Personal Telegram',
    enabled: true,
    kind: 'destination',
    hasGroupTarget: false,
    status: 'active',
    bindingCount: 1,
    providers: ['telegram'],
    targets: [
      {
        targetType: 'chat',
        targetId: '10001',
        label: 'Me',
        providerType: 'telegram',
        accountName: 'TG Bot',
        isGroup: false,
      },
    ],
  };
  const group: ChannelAliasSummary = {
    id: 'dest-group',
    alias: 'qq-group',
    displayName: 'Alerts Group',
    enabled: true,
    kind: 'destination',
    hasGroupTarget: true,
    status: 'active',
    bindingCount: 1,
    providers: ['qq_official'],
    targets: [
      {
        targetType: 'group',
        targetId: 'GROUP_1',
        label: 'Team Group',
        providerType: 'qq_official',
        accountName: 'QQ Bot',
        isGroup: true,
      },
    ],
  };
  const collection: ChannelAliasSummary = {
    id: 'dest-collection',
    alias: 'group-all',
    displayName: '全部提醒',
    enabled: true,
    kind: 'group',
    hasGroupTarget: false,
    status: 'active',
    bindingCount: 2,
    providers: ['telegram'],
    targets: [
      {
        targetType: 'chat',
        targetId: '10001',
        label: '我',
        providerType: 'telegram',
        accountName: 'Ops TG Bot',
        isGroup: false,
      },
      {
        targetType: 'group',
        targetId: 'GROUP_2',
        label: '家人群',
        providerType: 'telegram',
        accountName: 'Ops TG Bot',
        isGroup: true,
      },
    ],
  };

  it('keeps group and single destinations and their targets visible after selecting groups', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RoutingTargetPicker
          compact
          selectedAliases={['tg-personal', 'qq-group', 'group-all']}
          onChange={() => {}}
          destinations={[single, group, collection]}
        />
      </MgUiProvider>,
    );
    for (const text of [
      'Personal Telegram',
      'Alerts Group',
      '全部提醒',
      'Me · Telegram Bot（TG Bot）',
      'Team Group · QQ 官方 Bot（QQ Bot）',
      '我 · Telegram Bot（Ops TG Bot）、家人群 · Telegram Bot（Ops TG Bot）',
      '个人',
      '群聊',
      '接收组 (2)',
    ]) {
      expect(html).toContain(text);
    }
  });
});

describe('Routing editor details and AI filter behavior', () => {
  const renderForm = (
    draft: Parameters<typeof toRoutingDraft>[0],
    overrides: Partial<Parameters<typeof RoutingRuleForm>[0]> = {},
  ) =>
    renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AiReadinessProvider initialReadiness={READY_AI}>
          <RoutingRuleForm
            draft={toRoutingDraft(draft)}
            patch={() => {}}
            channels={[]}
            previewOptions={[]}
            previewAuditId=""
            onPreviewAuditChange={() => {}}
            onRunPreview={() => {}}
            previewing={false}
            preview={null}
            saving={false}
            error={null}
            onSubmit={() => {}}
            onClose={() => {}}
            {...overrides}
          />
        </AiReadinessProvider>
      </MgUiProvider>,
    );

  it('keeps enabled and all-sources controls on the sources heading row', () => {
    const html = renderForm(null);
    const headingAt = html.indexOf('1. 消息来源');
    const allSourcesAt = html.indexOf('所有来源');
    const enabledAt = html.indexOf('启用此规则');
    expect(headingAt).toBeGreaterThan(-1);
    expect(allSourcesAt).toBeGreaterThan(headingAt);
    expect(enabledAt).toBeGreaterThan(allSourcesAt);
  });

  it('allows selecting include/exclude categories before any category is checked', () => {
    expect(categoryFilterState([], [])).toBe('any');
    expect(categoryFilterState(['finance'], [])).toBe('include');
    expect(categoryFilterState([], ['spam'])).toBe('exclude');
    expect(categoryFilterState(['finance'], ['spam'])).toBe('mixed');
    expect(resolveCategoryFilterMode('any', 'include')).toBe('include');
    expect(resolveCategoryFilterMode('any', 'exclude')).toBe('exclude');
    expect(resolveCategoryFilterMode('any', null)).toBe('any');
    expect(resolveCategoryFilterMode('include', 'exclude')).toBe('include');
    expect(
      switchCategoryFilterMode({ aiCategories: [], aiExcludedCategories: [] }, 'include'),
    ).toEqual({ aiCategories: [], aiExcludedCategories: [] });
    expect(
      switchCategoryFilterMode({ aiCategories: ['finance'], aiExcludedCategories: [] }, 'exclude'),
    ).toEqual({ aiCategories: [], aiExcludedCategories: ['finance'] });
    expect(
      switchCategoryFilterMode(
        { aiCategories: ['finance'], aiExcludedCategories: ['spam'] },
        'include',
      ),
    ).toEqual({ aiCategories: ['finance', 'spam'], aiExcludedCategories: [] });
  });

  it('keeps an explicit unrestricted urgency selection through a rule round trip', () => {
    const draft = toRoutingDraft({ ...BASE_RULE, mode: 'ai_filter', conditions: {} });
    expect(effectiveUrgencyLevels(draft)).toEqual(['normal', 'high', 'critical']);
    const conditions = buildConditions({
      ...draft,
      aiUrgencies: urgencyLevelsFromMinimum('all', draft.mode),
    });
    expect(conditions.aiUrgencies).toEqual(['low', 'normal', 'high', 'critical']);
    expect(
      effectiveUrgencyLevels(toRoutingDraft({ ...BASE_RULE, mode: 'ai_filter', conditions })),
    ).toEqual(ORDERED_URGENCIES);
  });

  it('shows the effective minimum urgency for each mode', () => {
    const organize = renderForm({
      ...BASE_RULE,
      mode: 'ai_organize',
      conditions: {},
    });
    expect(organize).toContain('AI 紧急度: 不限');
    expect(organize).not.toContain('AI 紧急度: 不限分类');

    const filter = renderForm({
      ...BASE_RULE,
      mode: 'ai_filter',
      conditions: {},
    });
    expect(filter).toContain('AI 紧急度: 至少达到 普通');
    expect(filter).not.toContain('AI 紧急度: 不限分类');
  });

  it('explains existing recommendation filters and allows removing them', () => {
    const plain = renderForm({ ...BASE_RULE, mode: 'ai_filter', conditions: {} });
    expect(plain).not.toContain('移除条件');
    const legacy = renderForm({
      ...BASE_RULE,
      mode: 'ai_filter',
      conditions: { aiShouldNotify: false },
    });
    expect(legacy).toContain('只发送 AI 认为可以忽略的消息');
    expect(legacy).toContain('移除条件');

    const draft = toRoutingDraft({
      ...BASE_RULE,
      mode: 'ai_filter',
      conditions: { aiShouldNotify: false },
    });
    expect(hasNotifyCondition(draft)).toBe(true);
    expect(buildConditions(draft)).toEqual({ aiShouldNotify: false });
    expect(buildConditions({ ...draft, notify: 'any' })).toEqual({});
  });

  it('uses smart defaults on mode switch without forcing notification advice', () => {
    const fresh = toRoutingDraft(null);
    const filter = applyRoutingModeChange(fresh, 'ai_filter');
    expect(filter).toMatchObject({
      mode: 'ai_filter',
      contentPreset: 'smart',
      aiUrgencies: ['high', 'critical'],
      notify: 'any',
    });

    const customized = { ...fresh, mode: 'ai_filter' as const, aiUrgencies: ['low' as const] };
    expect(applyRoutingModeChange(customized, 'ai_filter').aiUrgencies).toEqual(['low']);
    expect(applyRoutingModeChange({ ...fresh, notify: 'no' as const }, 'ai_filter').notify).toBe(
      'no',
    );
    expect(applyRoutingModeChange({ ...fresh, notify: 'no' as const }, 'direct').notify).toBe(
      'any',
    );
  });
});
