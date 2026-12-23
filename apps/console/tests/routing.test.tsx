import { describe, expect, it } from 'bun:test';
import { MgUiProvider, createTranslator } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { AiReadinessProvider } from '../src/features/ai/ai-readiness';
import type { AiReadinessState, RoutingRule } from '../src/api';
import { RoutingRuleForm } from '../src/features/routing/RoutingRuleForm';
import { AI_CATEGORIES } from '@mg/shared/contracts';
import { DEFAULT_MESSAGE_TEMPLATE } from '@mg/shared/contracts';
import {
  addCategoryValue,
  buildConditions,
  buildRoutingPayload,
  categoryLabel,
  channelSyncNotice,
  countUpgradableRules,
  describeChannelTarget,
  isLegacyDefaultTemplate,
  previewAiMode,
  ruleDraftUsesAi,
  removeCategoryValue,
  summarizeRoutingRule,
  syncAiPolicy,
  toRoutingDraft,
  validateRoutingDraft,
} from '../src/features/routing/model';
import { RuleCard } from '../src/features/routing/RuleCard';
import { RoutingPage } from '../src/pages/RoutingPage';
import { RoutingTargetPicker } from '../src/features/routing/RoutingTargetPicker';
import {
  buildDestinationOptions,
  buildRoutingSourceOptions,
  describeDestinationDetails,
  destinationStatusWarning,
  draftHasSourceConstraint,
  groupRulesBySource,
  hasExplicitSourceChoice,
  applySourceRefToDraft,
  buildRoutingPageUrl,
  parseRoutingDeepLink,
  parseRoutingSourceRef,
} from '../src/features/routing/selection';
import {
  applyRoutingModeChange,
  categoryFilterState,
  effectiveUrgencyLevels,
  hasNotifyCondition,
  ORDERED_URGENCIES,
  resolveCategoryFilterMode,
  switchCategoryFilterMode,
  urgencyLevelsFromMinimum,
} from '../src/features/routing/ai-filters';

// --- model ---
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

describe('Notification rule plain-language summary', () => {
  it('describes which messages, how, where and what for a filtered mail rule', () => {
    const rule: RoutingRule = {
      ...BASE_RULE,
      mode: 'ai_filter',
      contentPreset: 'summary_original',
      conditions: {
        sourceTypes: ['email'],
        mailboxIds: ['mbx-1'],
        sender: { mode: 'contains', value: 'bank', caseSensitive: false },
        aiUrgencies: ['high', 'critical'],
      },
    };
    const summary = summarizeRoutingRule(rule, {
      t: createTranslator('zh-CN'),
      channels: [{ alias: 'qq-work', displayName: 'QQ 工作群' }],
      mailboxes: [{ id: 'mbx-1', name: '工作邮箱' }],
    });
    expect(summary.messages).toContain('邮件');
    expect(summary.messages).toContain('工作邮箱');
    expect(summary.messages).toContain('发送者 包含「bank」');
    expect(summary.messages).toContain('AI 紧急度 高, 紧急');
    expect(summary.mode).toBe('只发重要消息');
    expect(summary.destination).toBe('QQ 工作群 (qq-work)');
    expect(summary.format).toBe('摘要与原文');
    expect(summary.extras).toEqual(['命中后停止']);
    expect(summary.upgradable).toBe(false);
  });

  it('falls back to all messages and resolves unknown channels by alias', () => {
    const summary = summarizeRoutingRule(BASE_RULE, { t: createTranslator('en-US') });
    expect(summary.messages).toBe('All messages');
    expect(summary.destination).toBe('qq-work');
    expect(summary.mode).toBe('Send AI Summary');
    expect(summary.format).toBe('Smart summary');
  });

  it('flags only stock-template custom rules as upgradable', () => {
    const legacy: RoutingRule = { ...BASE_RULE, contentPreset: 'custom' };
    const customized: RoutingRule = {
      ...BASE_RULE,
      contentPreset: 'custom',
      messageTemplate: '{{ai.summary}}',
    };
    expect(isLegacyDefaultTemplate(legacy)).toBe(true);
    expect(isLegacyDefaultTemplate(customized)).toBe(false);
    expect(isLegacyDefaultTemplate(BASE_RULE)).toBe(false);
    expect(countUpgradableRules([legacy, customized, BASE_RULE])).toBe(1);
  });

  it('defaults rule push locale to inherit and round-trips overrides', () => {
    expect(toRoutingDraft(BASE_RULE).pushLocale).toBe('inherit');
    expect(
      buildRoutingPayload({ ...toRoutingDraft(BASE_RULE), pushLocale: 'en-US' }).pushLocale,
    ).toBe('en-US');
    expect(toRoutingDraft({ ...BASE_RULE, pushLocale: 'zh-CN' }).pushLocale).toBe('zh-CN');
  });
});

describe('Routing drawer draft handling', () => {
  it('starts with local forwarding and preserves saved smart templates', () => {
    expect(ruleDraftUsesAi(toRoutingDraft(null))).toBe(false);
    expect(toRoutingDraft(BASE_RULE).contentPreset).toBe('smart');
  });
  it('keeps filter exclusions scoped to AI screening', () => {
    const draft = toRoutingDraft({
      ...BASE_RULE,
      mode: 'ai_filter',
      conditions: { aiExcludedCategories: ['social', 'promo'] },
    });
    expect(buildConditions(draft)).toEqual({ aiExcludedCategories: ['social', 'promo'] });
    expect(buildConditions({ ...draft, mode: 'direct' })).toEqual({});
  });
  it('defaults new rules to AI summary with smart content when AI is ready and forward otherwise', () => {
    const draft = toRoutingDraft(null);
    expect(draft.mode).toBe('direct');
    expect(draft.contentPreset).toBe('original');
    expect(draft.fallback).toBe('forward_original');
    expect(draft.template).toBe(DEFAULT_MESSAGE_TEMPLATE);

    const aiDraft = toRoutingDraft(null, true);
    expect(aiDraft.mode).toBe('ai_organize');
    expect(aiDraft.contentPreset).toBe('smart');
    // Saved modes are preserved regardless of current AI readiness.
    expect(toRoutingDraft({ ...BASE_RULE, mode: 'direct' }, true).mode).toBe('direct');
    expect(toRoutingDraft({ ...BASE_RULE, mode: 'ai_filter' }, false).mode).toBe('ai_filter');

    const payload = buildRoutingPayload({
      ...draft,
      name: '  ',
      channel: 'tg',
      channels: ['tg'],
      priority: '5',
    });
    expect(payload).toMatchObject({
      mode: 'direct',
      targetChannelAlias: 'tg',
      targetChannelAliases: ['tg'],
      priority: 5,
      messageTemplate: DEFAULT_MESSAGE_TEMPLATE,
    });
    expect(payload.name).toBeUndefined();
  });

  it('allows blank name (auto-generated) and validates destinations, priority, and custom template', () => {
    const draft = toRoutingDraft(BASE_RULE);
    expect(draft.channel).toBe('qq-work');
    expect(
      buildRoutingPayload({ ...draft, channel: '  tg  ', channels: [] }).targetChannelAlias,
    ).toBe('tg');

    expect(validateRoutingDraft({ ...draft, name: '  ' })).toBeNull();
    expect(validateRoutingDraft({ ...draft, channel: '   ', channels: [] })).toBe('channel');
    expect(validateRoutingDraft({ ...draft, priority: '-1' })).toBe('priority');
    expect(validateRoutingDraft(draft)).toBeNull();
  });

  it('persists the template verbatim and requires text only for the custom preset', () => {
    const custom = { ...toRoutingDraft(BASE_RULE), contentPreset: 'custom' as const };
    expect(validateRoutingDraft({ ...custom, template: '   ' })).toBe('template');
    expect(validateRoutingDraft({ ...custom, template: '{{ai.summary}}' })).toBeNull();
    // A non-custom preset keeps the stored template so switching back restores it.
    expect(validateRoutingDraft({ ...custom, contentPreset: 'smart', template: '' })).toBeNull();
    expect(
      buildRoutingPayload({
        ...custom,
        contentPreset: 'smart',
        template: '  {{event.title}}  ',
      }).messageTemplate,
    ).toBe('  {{event.title}}  ');
  });

  it('keeps the legacy aiPolicy override coherent with the chosen mode', () => {
    expect(syncAiPolicy('direct', 'force_on')).toBe('skip_fast_path');
    expect(syncAiPolicy('ai_organize', 'skip_fast_path')).toBe('inherit');
    expect(syncAiPolicy('ai_filter', 'skip_fast_path')).toBe('inherit');
    expect(syncAiPolicy('ai_organize', 'inherit')).toBe('inherit');
    expect(syncAiPolicy('ai_filter', 'force_on')).toBe('force_on');

    const direct = buildRoutingPayload({
      ...toRoutingDraft(BASE_RULE),
      mode: 'direct',
      aiPolicy: 'force_on',
    });
    expect(direct.mode).toBe('direct');
    expect(direct.aiPolicy).toBe('skip_fast_path');
  });

  it('previews with the AI mode the rule would really use', () => {
    const organize = { ...toRoutingDraft(BASE_RULE), mode: 'ai_organize' as const };
    expect(previewAiMode(organize, true)).toBe('live');
    expect(previewAiMode(organize, false)).toBe('skip');
    expect(previewAiMode({ ...organize, mode: 'direct', contentPreset: 'original' }, true)).toBe(
      'skip',
    );
    expect(previewAiMode({ ...organize, mode: 'ai_filter', contentPreset: 'original' }, true)).toBe(
      'live',
    );
    expect(previewAiMode({ ...organize, contentPreset: 'custom' }, true)).toBe('live');
    expect(previewAiMode({ ...organize, contentPreset: 'summary_original' }, true)).toBe('live');
  });

  it('round-trips explicit mixed sources and preserves stored conjunctive filters', () => {
    const both = { sourceKeys: ['repo'], mailboxIds: ['work'] };
    const draft = toRoutingDraft({ ...BASE_RULE, conditions: both });
    expect(buildConditions(draft)).toEqual(both);
    const mixed = toRoutingDraft({ ...BASE_RULE, conditions: { ...both, sourceMatch: 'any' } });
    expect(buildConditions(mixed)).toEqual({ ...both, sourceMatch: 'any' });
    expect(buildConditions({ ...mixed, sourceKeys: '' })).toEqual({ mailboxIds: ['work'] });
  });

  it('drops empty filters instead of persisting blank conditions', () => {
    const draft = {
      ...toRoutingDraft(BASE_RULE),
      sourceKeys: ' , ',
      sender: { enabled: true, mode: 'contains' as const, value: '   ', caseSensitive: false },
      notify: 'no' as const,
    };
    expect(buildConditions(draft)).toEqual({ aiShouldNotify: false });
  });
});

describe('Routing AI category selection', () => {
  it('summarizes canonical and legacy category values with friendly labels', () => {
    const summary = summarizeRoutingRule(
      {
        ...BASE_RULE,
        mode: 'ai_filter',
        conditions: { aiCategories: ['OTP', 'marketing'], aiExcludedCategories: ['spam', 'weird'] },
      },
      { t: createTranslator('zh-CN') },
    );
    expect(summary.messages).toContain('AI 分类 验证码, 营销推广');
    expect(summary.messages).toContain('忽略分类 垃圾消息, weird');

    const english = summarizeRoutingRule(
      { ...BASE_RULE, conditions: { aiCategories: ['verification', 'social'] } },
      { t: createTranslator('en-US') },
    );
    expect(english.messages).toContain('AI category Verification code, Social activity');
  });

  it('keeps an unknown legacy value readable instead of calling it "other"', () => {
    const t = createTranslator('zh-CN');
    expect(categoryLabel('otp', t)).toBe('验证码');
    expect(categoryLabel('promo', t)).toBe('营销推广');
    expect(categoryLabel('custom-bucket', t)).toBe('custom-bucket');
    expect(categoryLabel('custom-bucket', createTranslator('en-US'))).toBe('custom-bucket');
  });

  it('round-trips a stored legacy value and preserves it next to selected categories', () => {
    const draft = toRoutingDraft({
      ...BASE_RULE,
      mode: 'ai_filter',
      conditions: { aiCategories: ['otp', 'finance'], aiExcludedCategories: ['promo'] },
    });
    expect(draft.aiCategories).toEqual(['otp', 'finance']);
    expect(draft.aiExcludedCategories).toEqual(['promo']);
    expect(buildConditions(draft)).toEqual({
      aiCategories: ['otp', 'finance'],
      aiExcludedCategories: ['promo'],
    });
    expect(
      buildConditions({ ...draft, aiCategories: ['otp', ' ', 'newsletter'] }).aiCategories,
    ).toEqual(['otp', 'newsletter']);
  });

  it('selects every standard category without duplicating an existing alias', () => {
    expect(AI_CATEGORIES).toHaveLength(14);
    expect(addCategoryValue([], 'finance')).toEqual(['finance']);
    expect(addCategoryValue(['payment'], 'finance')).toEqual(['payment']);
    expect(removeCategoryValue(['otp', 'finance'], 'verification')).toEqual(['finance']);
  });

  it('summarizes single-entry category filters including legacy aliases under mode controls', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AiReadinessProvider initialReadiness={READY_AI}>
          <RoutingRuleForm
            draft={{
              ...toRoutingDraft({
                ...BASE_RULE,
                mode: 'ai_filter',
                conditions: { aiCategories: ['otp', 'custom-bucket'] },
              }),
            }}
            patch={() => {}}
            channels={[]}
            filtersOpen
            onFiltersOpenChange={() => {}}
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
    expect(html).toContain('验证码');
    expect(html).toContain('custom-bucket');
    expect(html).not.toContain('>otp<');
  });
});

describe('Routing channel discovery', () => {
  const t = createTranslator('zh-CN');
  const CHANNEL: ChannelAliasSummary = {
    alias: 'qq-work',
    displayName: 'QQ 工作群',
    enabled: true,
    bindingCount: 2,
    providers: ['qq_official', 'telegram'],
    targets: [
      {
        targetType: 'group',
        targetId: 'GROUP_1',
        label: '研发群',
        providerType: 'qq_official',
        accountName: '主用 QQ Bot',
      },
      {
        targetType: 'chat',
        targetId: '-100200',
        label: null,
        providerType: 'telegram',
        accountName: '运维 TG Bot',
      },
    ],
  };

  it('describes each target by label or target kind and keeps the account visible', () => {
    expect(describeChannelTarget(CHANNEL.targets[0]!, t)).toBe(
      '研发群 · QQ 官方 Bot（主用 QQ Bot）',
    );
    expect(describeChannelTarget(CHANNEL.targets[1]!, t)).toBe(
      'Telegram 会话 -100200 · Telegram Bot（运维 TG Bot）',
    );
  });

  it('surfaces the channel targets inside the rule summary', () => {
    const summary = summarizeRoutingRule(BASE_RULE, {
      t,
      channels: [CHANNEL],
    });
    expect(summary.destination).toBe('QQ 工作群 (qq-work)');
    expect(summary.targets).toEqual([
      '研发群 · QQ 官方 Bot（主用 QQ Bot）',
      'Telegram 会话 -100200 · Telegram Bot（运维 TG Bot）',
    ]);

    // An unknown alias keeps the raw alias and reports no targets.
    const unknown = summarizeRoutingRule(BASE_RULE, { t, channels: [] });
    expect(unknown.destination).toBe('qq-work');
    expect(unknown.targets).toEqual([]);
  });

  it('reports an unreachable gateway as retryable instead of "no channels"', () => {
    expect(channelSyncNotice({ channels: [], stale: false }, t)).toEqual({
      tone: 'success',
      message: '0 个接收位置',
      retry: false,
    });
    expect(channelSyncNotice({ channels: [CHANNEL], stale: true }, t)).toEqual({
      tone: 'warning',
      message: '接收位置暂不可用，展示上次结果',
      retry: true,
    });
    expect(
      channelSyncNotice({ channels: [], stale: true, error: 'Gateway request timed out' }, t),
    ).toEqual({
      tone: 'danger',
      message: '无法加载接收位置：Gateway request timed out',
      retry: true,
    });
  });
});

describe('Routing UI surfaces', () => {
  it('offers one rule creation action while the list loads', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RoutingPage />
      </MgUiProvider>,
    );
    expect(html).toContain('通知规则');
    expect(html.match(/新建通知规则/g)).toHaveLength(1);
    expect(html).toContain('刷新');
    expect(html).not.toContain('同步接收位置');
    expect(html).not.toMatch(/<select[\s>]/i);
  });

  it('renders a compact rule card with one natural-language summary sentence', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RuleCard
          rule={{
            ...BASE_RULE,
            conditions: { mailboxIds: ['mbx-1'] },
            mode: 'ai_filter',
            contentPreset: 'summary_original',
          }}
          index={0}
          total={2}
          channels={[
            {
              alias: 'qq-work',
              displayName: 'QQ 工作群',
              enabled: true,
              bindingCount: 1,
              providers: ['telegram'],
              targets: [
                {
                  targetType: 'chat',
                  targetId: '-100200',
                  label: '运维群',
                  providerType: 'telegram',
                  accountName: '运维 TG Bot',
                },
              ],
            },
          ]}
          mailboxes={[
            {
              id: 'mbx-1',
              name: '工作邮箱',
              emailAddress: 'work@example.com',
              providerPreset: 'qq',
              enabled: true,
              folders: ['INBOX'],
              pollIntervalSeconds: 300,
              lastPolledAt: null,
              lastPollStatus: null,
              lastError: null,
              createdAt: '2026-12-15T00:00:00.000Z',
              updatedAt: '2026-12-15T00:00:00.000Z',
            },
          ]}
          busy={false}
          onToggle={() => {}}
          onMove={() => {}}
          onEdit={() => {}}
        />
      </MgUiProvider>,
    );
    // One sentence reads source → mode → destination; secondary facts stay compact.
    expect(html).toContain('工作邮箱');
    expect(html).toContain('只发重要消息');
    expect(html).toContain('QQ 工作群 (qq-work)');
    expect(html).toContain('摘要与原文');
    expect(html).toContain('运维群 · Telegram Bot（运维 TG Bot）');
    expect(html).toContain('命中后停止');
    // Disabled move-up is reflected in the first card's ordering controls.
    expect(html).toContain('aria-label="上移"');
    expect(html).not.toContain('aria-label="删除"');
    expect(html).not.toMatch(/<select[\s>]/i);
    for (const label of ['哪些消息', '如何处理', '发到哪里', '发送内容']) {
      expect(html).not.toContain(label);
    }
  });

  it('renders single-page three-section layout with advanced settings collapsed, AI readiness gate, and conflict alert', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AiReadinessProvider initialReadiness={READY_AI}>
          <RoutingRuleForm
            draft={toRoutingDraft(BASE_RULE)}
            patch={() => {}}
            channels={[]}
            filtersOpen={false}
            onFiltersOpenChange={() => {}}
            previewOptions={[]}
            previewAuditId=""
            onPreviewAuditChange={() => {}}
            onRunPreview={() => {}}
            previewing={false}
            preview={null}
            saving={false}
            error={null}
            versionConflict
            onSubmit={() => {}}
            onClose={() => {}}
          />
        </AiReadinessProvider>
      </MgUiProvider>,
    );
    for (const heading of ['1. 消息来源', '2. 通知方式', '3. 发送到']) {
      expect(html).toContain(heading);
    }
    expect(html).toContain('全部发送 AI 摘要');
    expect(html).not.toContain('全部发送原文');
    expect(html).toContain('规则效果预览');
    expect(html).toContain('这条规则已被修改，请刷新后再保存');
    // Advanced settings stay collapsed until opened.
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
    expect(html).not.toContain('消息模板');
    expect(html).toContain('推送文案语言');
  });

  it('lists destination targets with group badges and warns when an alias is missing', () => {
    const channels: ChannelAliasSummary[] = [
      {
        id: 'ch-1',
        alias: 'qq-work',
        displayName: 'QQ 工作群',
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
            label: '研发群',
            providerType: 'qq_official',
            accountName: '主用 QQ Bot',
          },
        ],
      },
    ];
    const render = (draft: Parameters<typeof toRoutingDraft>[0], list = channels) =>
      renderToStaticMarkup(
        <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
          <AiReadinessProvider initialReadiness={READY_AI}>
            <RoutingRuleForm
              draft={toRoutingDraft(draft)}
              patch={() => {}}
              channels={list}
              filtersOpen={false}
              onFiltersOpenChange={() => {}}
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

    const available = render(BASE_RULE);
    expect(available).toContain('QQ 工作群');
    expect(available).toContain('研发群');
    expect(available).not.toContain('绑定异常');

    const missing = render({
      ...BASE_RULE,
      targetChannelAlias: 'deleted',
      targetChannelAliases: ['deleted'],
    });
    expect(missing).toContain('deleted');
    expect(missing).toContain('绑定异常');
  });

  it('shows AI lock notice and preserves existing AI config in mixed forms when AI is not ready', () => {
    const unreadyAi: AiReadinessState = {
      ...READY_AI,
      ready: false,
      canEnableMaster: false,
      masterEnabled: false,
      reason: 'untested_providers',
    };
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AiReadinessProvider initialReadiness={unreadyAi}>
          <RoutingRuleForm
            draft={toRoutingDraft({
              ...BASE_RULE,
              mode: 'ai_organize',
              contentPreset: 'custom',
              messageTemplate: '{{ai.summary}}',
            })}
            patch={() => {}}
            channels={[]}
            filtersOpen={false}
            onFiltersOpenChange={() => {}}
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
    expect(html).toContain('前往 AI 设置');
    expect(html).toContain('AI 摘要');
    expect(html).toContain('{{ai.summary}}');
    // One readiness notice per form, not one per section.
    expect((html.match(/前往 AI 设置/g) ?? []).length).toBe(1);
  });
});

// --- form ---
const BASE_RULE_FORM: RoutingRule = {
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

const READY_AI_FORM: AiReadinessState = {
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

describe('Notification rules grouped by source', () => {
  const t = createTranslator('zh-CN');
  const mailboxes = [
    { id: 'mbx-1', name: '工作邮箱' },
    { id: 'mbx-2', name: '个人邮箱' },
  ];
  const sources = [
    { key: 'github', name: 'GitHub' },
    { key: 'stripe', name: 'Stripe' },
  ];

  it('places single-source rules under their source and everything else in shared rules', () => {
    const rules: RoutingRule[] = [
      {
        ...BASE_RULE_FORM,
        id: 'r-mailbox',
        name: '工作邮件',
        conditions: { mailboxIds: ['mbx-1'] },
      },
      {
        ...BASE_RULE_FORM,
        id: 'r-shared',
        name: '多来源',
        conditions: { sourceKeys: ['github', 'stripe'] },
      },
      {
        ...BASE_RULE_FORM,
        id: 'r-webhook',
        name: 'GitHub 通知',
        conditions: { sourceKeys: ['github'] },
      },
      { ...BASE_RULE_FORM, id: 'r-all', name: '全部来源', conditions: {} },
    ];
    const groups = groupRulesBySource(rules, { mailboxes, sources, t });
    expect(groups.map((group) => [group.key, group.label, group.kind])).toEqual([
      ['mailbox:mbx-1', '工作邮箱', 'mailbox'],
      ['shared', '共享规则', 'shared'],
      ['webhook:github', 'GitHub', 'webhook'],
    ]);
    expect(groups[0]!.rules.map((entry) => [entry.rule.id, entry.index])).toEqual([
      ['r-mailbox', 0],
    ]);
    expect(groups[1]!.rules.map((entry) => entry.rule.id)).toEqual(['r-shared', 'r-all']);
    expect(groups[2]!.rules.map((entry) => [entry.rule.id, entry.index])).toEqual([
      ['r-webhook', 2],
    ]);
  });

  it('ignores the internal mail key and keeps unknown source names readable', () => {
    const rules: RoutingRule[] = [
      {
        ...BASE_RULE_FORM,
        id: 'r-mail',
        conditions: { mailboxIds: ['mbx-1'], sourceKeys: ['mail-collector'] },
      },
      { ...BASE_RULE_FORM, id: 'r-gone', conditions: { sourceKeys: ['deleted-source'] } },
    ];
    const groups = groupRulesBySource(rules, { mailboxes, sources, t });
    expect(groups.map((group) => group.key)).toEqual(['mailbox:mbx-1', 'webhook:deleted-source']);
    expect(groups[1]!.label).toBe('deleted-source');
  });
});

describe('Routing form simplification', () => {
  const renderForm = (
    overrides: Partial<Parameters<typeof RoutingRuleForm>[0]> = {},
    readiness: AiReadinessState = READY_AI_FORM,
  ) =>
    renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AiReadinessProvider initialReadiness={readiness}>
          <RoutingRuleForm
            draft={toRoutingDraft(BASE_RULE_FORM)}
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

  it('requires an explicit source choice for new rules while old unrestricted rules stay valid', () => {
    const empty = toRoutingDraft(null);
    expect(draftHasSourceConstraint(empty)).toBe(false);
    expect(hasExplicitSourceChoice(empty, false)).toBe(false);
    expect(hasExplicitSourceChoice(empty, true)).toBe(true);
    expect(hasExplicitSourceChoice({ ...empty, mailboxIds: ['mbx-1'] }, false)).toBe(true);
    expect(hasExplicitSourceChoice({ ...empty, sourceKeys: 'github' }, false)).toBe(true);
    expect(hasExplicitSourceChoice({ ...empty, sourceTypes: ['email'] }, false)).toBe(true);

    // An existing rule without source constraints keeps its "all sources" meaning.
    const existing = toRoutingDraft(BASE_RULE_FORM);
    expect(draftHasSourceConstraint(existing)).toBe(false);
    expect(hasExplicitSourceChoice(existing, true)).toBe(true);
  });

  it('offers real mailbox and webhook sources and keeps filters, advanced and preview collapsed', () => {
    const html = renderForm({
      draft: { ...toRoutingDraft(null), channel: 'qq-work', channels: ['qq-work'] },
      isNewRule: true,
      mailboxes: [{ id: 'mbx-1', name: '工作邮箱', emailAddress: 'work@example.com' }],
      sources: [{ key: 'github', name: 'GitHub', adapter: { type: 'generic_json' } }],
    });
    expect(html).toContain('1. 消息来源');
    expect(html).toContain('2. 通知方式');
    expect(html).toContain('3. 发送到');
    expect(html).toContain('所有来源');
    const filtersId =
      /aria-expanded="false" aria-controls="([^"]+)"[^>]*><span[^>]*><span>更多筛选/.exec(
        html,
      )?.[1];
    expect(filtersId).toBeDefined();
    expect(html).toMatch(new RegExp(`<div id="${filtersId}"[^>]* inert=""`));
    expect(html).toContain('选择邮箱或 Webhook');
    expect(html).toContain('aria-label="邮箱或 Webhook 来源"');
    expect(html).not.toContain('work@example.com');
    expect(html).not.toContain('github · Webhook');
    const selected = renderForm({
      draft: { ...toRoutingDraft(null), mailboxIds: ['mbx-1'], sourceKeys: 'github' },
      mailboxes: [{ id: 'mbx-1', name: '工作邮箱', emailAddress: 'work@example.com' }],
      sources: [{ key: 'github', name: 'GitHub', adapter: { type: 'generic_json' } }],
    });
    expect(selected).toContain('work@example.com');
    expect(selected).toContain('GitHub');
    expect(selected).not.toContain('已配置：原始消息');
    // Name editing is not a fourth top-level block; it lives behind advanced settings.
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
  });

  it('builds searchable source options with email primary and distinct custom names', () => {
    const options = buildRoutingSourceOptions({
      mailboxes: [
        { id: 'mbx-1', name: '工作邮箱', emailAddress: 'work@example.com' },
        { id: 'mbx-2', name: 'same@example.com', emailAddress: 'same@example.com' },
        { id: 'mbx-3', name: 'alias', emailAddress: 'work@example.com' },
      ],
      sources: [{ key: 'github', name: 'GitHub', adapter: { type: 'generic_json' } }],
      unavailableMailboxIds: ['gone'],
      unknownSourceKeys: ['removed'],
      adapterTypeLabel: () => 'JSON',
      unavailableMailboxLabel: (id) => `已移除邮箱 ${id}`,
    });
    expect(options.map((option) => option.value)).toEqual([
      'mailbox:mbx-1',
      'mailbox:mbx-2',
      'mailbox:mbx-3',
      'mailbox:gone',
      'source:github',
      'source:removed',
    ]);
    expect(options[0]).toMatchObject({
      label: 'work@example.com',
      description: '工作邮箱',
    });
    // Same address as custom name: show it once as the primary label.
    expect(options[1]).toMatchObject({ label: 'same@example.com' });
    expect(options[1]?.description).toBeUndefined();
    // Distinct records with the same address all stay selectable.
    expect(options[2]).toMatchObject({
      value: 'mailbox:mbx-3',
      label: 'work@example.com',
      description: 'alias',
    });
    expect(options[4]).toMatchObject({
      label: 'GitHub',
      description: 'github · JSON',
    });
  });

  it('summarises three or more selected destinations with the shared Select count', () => {
    const destinations = ['one', 'two', 'three'].map((alias, index) => ({
      id: `dest-${index}`,
      alias,
      displayName: `Destination ${alias}`,
      enabled: true,
      kind: 'destination' as const,
      hasGroupTarget: false,
      status: 'active' as const,
      bindingCount: 1,
      providers: [],
      targets: [],
    }));
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RoutingTargetPicker
          selectedAliases={['one', 'two', 'three']}
          onChange={() => {}}
          destinations={destinations}
        />
      </MgUiProvider>,
    );
    expect(html).toContain('已选 3 项');
    expect(html).toContain('aria-label="发送到"');
  });

  it('keeps legacy event-type conditions visible instead of dropping them', () => {
    const html = renderForm({
      draft: toRoutingDraft({ ...BASE_RULE_FORM, conditions: { sourceTypes: ['email'] } }),
    });
    expect(html).toContain('同时按事件类型匹配：邮件');
    expect(html).toContain('规则效果预览');
    const empty = renderForm({ draft: toRoutingDraft(null), isNewRule: true });
    expect(empty).not.toContain('同时按事件类型匹配');
    expect(empty).not.toContain('规则效果预览');
  });

  it('shows one AI condition area with a single edit toggle and a combined summary', () => {
    const html = renderForm({
      draft: toRoutingDraft({
        ...BASE_RULE_FORM,
        mode: 'ai_filter',
        conditions: {
          aiCategories: ['verification', 'finance'],
          aiUrgencies: ['high', 'critical'],
          aiShouldNotify: true,
        },
      }),
    });
    expect(html).toContain('AI 条件');
    expect(html).toContain('仅接收所选分类: 验证码, 资金交易');
    expect(html).toContain('至少达到 高');
    expect(html).toContain('只发送 AI 认为需要提醒的消息');
    expect((html.match(/>调整</g) ?? []).length).toBe(1);
  });

  it('locks the AI condition toggle when AI is not ready', () => {
    const unreadyAi: AiReadinessState = {
      ...READY_AI_FORM,
      ready: false,
      canEnableMaster: false,
      masterEnabled: false,
      reason: 'untested_providers',
    };
    const html = renderForm(
      {
        draft: toRoutingDraft({
          ...BASE_RULE_FORM,
          mode: 'ai_organize',
          contentPreset: 'smart',
        }),
      },
      unreadyAi,
    );
    expect(html).toContain('AI 条件');
    expect(html).toMatch(/disabled=""[^>]*>调整<|>调整<[^>]*disabled=""/);
  });
});

describe('RoutingTargetPicker compact layout', () => {
  const destination: ChannelAliasSummary = {
    id: 'dest-1',
    alias: 'qq-work',
    displayName: 'QQ 工作群',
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
        label: '研发群',
        providerType: 'qq_official',
        accountName: '主用 QQ Bot',
      },
    ],
  };
  const renderPicker = (compact: boolean) =>
    renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RoutingTargetPicker
          compact={compact}
          selectedAliases={['qq-work']}
          onChange={() => {}}
          destinations={[destination]}
        />
      </MgUiProvider>,
    );

  it('uses the shared Select trigger in compact and full modes while keeping group details', () => {
    const full = renderPicker(false);
    const compact = renderPicker(true);
    expect(full).toContain('QQ 工作群');
    expect(full).toContain('群聊');
    expect(full).toContain('研发群 · QQ 官方 Bot（主用 QQ Bot）');
    expect(compact).toContain('QQ 工作群');
    expect(compact).toContain('群聊');
    expect(compact).toContain('研发群 · QQ 官方 Bot（主用 QQ Bot）');
    expect(compact).toContain('aria-expanded="false"');
    expect(compact).toContain('aria-label="新增接收位置"');
    expect(compact).not.toContain('收起');
    expect(compact).not.toContain('role="checkbox"');
  });

  it('does not label a destination group as personal and exposes all member targets as a tooltip', () => {
    const collection: ChannelAliasSummary = {
      ...destination,
      id: 'dest-group',
      alias: 'group-all',
      displayName: '全部提醒',
      kind: 'group',
      hasGroupTarget: false,
      bindingCount: 2,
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
          targetType: 'chat',
          targetId: '10002',
          label: '家人',
          providerType: 'telegram',
          accountName: 'Ops TG Bot',
          isGroup: false,
        },
      ],
    };
    const t = createTranslator('zh-CN');
    const options = buildDestinationOptions([collection], t);
    expect(options[0]?.description).toContain('接收组 (2)');
    expect(options[0]?.description).not.toContain('个人');
    expect(options[0]?.description).toContain('我 · Telegram Bot（Ops TG Bot）');
    expect(options[0]?.description).toContain('家人 · Telegram Bot（Ops TG Bot）');
    expect(describeDestinationDetails(collection, t)).toContain('接收组 (2)');
    expect(destinationStatusWarning(collection, t)).toBeNull();
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RoutingTargetPicker
          selectedAliases={['group-all']}
          onChange={() => {}}
          destinations={[collection]}
        />
      </MgUiProvider>,
    );
    expect(html).toContain('接收组 (2)');
    expect(html).not.toContain('>个人<');
    expect(html).toContain(
      'aria-label="我 · Telegram Bot（Ops TG Bot）、家人 · Telegram Bot（Ops TG Bot）"',
    );
  });
});

// --- picker ---
const BASE_RULE_PICKER: RoutingRule = {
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

const READY_AI_PICKER: AiReadinessState = {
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
        <AiReadinessProvider initialReadiness={READY_AI_PICKER}>
          <RoutingRuleForm
            draft={applySourceRefToDraft(toRoutingDraft(null, true), 'webhook:github')}
            patch={() => {}}
            channels={[]}
            sources={[{ key: 'github', name: 'GitHub', adapter: { type: 'generic_json' } }]}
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
        <AiReadinessProvider initialReadiness={READY_AI_PICKER}>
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
    const draft = toRoutingDraft({ ...BASE_RULE_PICKER, mode: 'ai_filter', conditions: {} });
    expect(effectiveUrgencyLevels(draft)).toEqual(['normal', 'high', 'critical']);
    const conditions = buildConditions({
      ...draft,
      aiUrgencies: urgencyLevelsFromMinimum('all', draft.mode),
    });
    expect(conditions.aiUrgencies).toEqual(['low', 'normal', 'high', 'critical']);
    expect(
      effectiveUrgencyLevels(
        toRoutingDraft({ ...BASE_RULE_PICKER, mode: 'ai_filter', conditions }),
      ),
    ).toEqual(ORDERED_URGENCIES);
  });

  it('shows the effective minimum urgency for each mode', () => {
    const organize = renderForm({
      ...BASE_RULE_PICKER,
      mode: 'ai_organize',
      conditions: {},
    });
    expect(organize).toContain('AI 紧急度: 不限');
    expect(organize).not.toContain('AI 紧急度: 不限分类');

    const filter = renderForm({
      ...BASE_RULE_PICKER,
      mode: 'ai_filter',
      conditions: {},
    });
    expect(filter).toContain('AI 紧急度: 至少达到 普通');
    expect(filter).not.toContain('AI 紧急度: 不限分类');
  });

  it('explains existing recommendation filters and allows removing them', () => {
    const plain = renderForm({ ...BASE_RULE_PICKER, mode: 'ai_filter', conditions: {} });
    expect(plain).not.toContain('移除条件');
    const legacy = renderForm({
      ...BASE_RULE_PICKER,
      mode: 'ai_filter',
      conditions: { aiShouldNotify: false },
    });
    expect(legacy).toContain('只发送 AI 认为可以忽略的消息');
    expect(legacy).toContain('移除条件');

    const draft = toRoutingDraft({
      ...BASE_RULE_PICKER,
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
