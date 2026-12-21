import { describe, expect, it } from 'bun:test';
import { MgUiProvider, createTranslator } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { AiReadinessProvider } from '../../components/ai/ai-readiness';
import type { AiReadinessState, RoutingRule } from '../../api';
import { RoutingRuleForm } from './RoutingRuleForm';
import { AI_CATEGORIES } from '../../../../ai-policy';
import { DEFAULT_MESSAGE_TEMPLATE } from '../../../../defaults';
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
} from './model';
import { RuleCard } from './RuleCard';
import { RoutingPage } from '../../pages/RoutingPage';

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
