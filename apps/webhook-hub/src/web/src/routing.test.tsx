import { describe, expect, it } from 'bun:test';
import { MgUiProvider, createTranslator } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import type { RoutingRule } from './api';
import { RoutingRuleForm } from './components/RoutingRuleForm';
import { AI_CATEGORIES } from '../../ai-policy';
import { DEFAULT_MESSAGE_TEMPLATE } from '../../defaults';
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
  removeCategoryValue,
  summarizeRoutingRule,
  syncAiPolicy,
  toRoutingDraft,
  validateRoutingDraft,
} from './components/routing/model';
import { RoutingPage, RuleCard } from './pages/RoutingPage';

const BASE_RULE: RoutingRule = {
  id: 'rule-1',
  name: 'Work mail',
  enabled: true,
  priority: 10,
  stopOnMatch: true,
  conditions: {},
  mode: 'ai_organize',
  contentPreset: 'smart',
  aiPolicy: 'inherit',
  aiFailureFallback: 'forward_original',
  targetChannelAlias: 'qq-work',
  messageTemplate: DEFAULT_MESSAGE_TEMPLATE,
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
};

describe('Routing rule plain-language summary', () => {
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
    expect(summary.mode).toBe('AI 智能筛选');
    expect(summary.destination).toBe('QQ 工作群 (qq-work)');
    expect(summary.format).toBe('摘要与原文');
    expect(summary.extras).toEqual(['命中后停止']);
    expect(summary.upgradable).toBe(false);
  });

  it('falls back to all messages and resolves unknown channels by alias', () => {
    const summary = summarizeRoutingRule(BASE_RULE, { t: createTranslator('en-US') });
    expect(summary.messages).toBe('All messages');
    expect(summary.destination).toBe('qq-work');
    expect(summary.mode).toBe('AI organizes');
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
});

describe('Routing drawer draft handling', () => {
  it('keeps filter exclusions scoped to AI screening', () => {
    const draft = toRoutingDraft({
      ...BASE_RULE,
      mode: 'ai_filter',
      conditions: { aiExcludedCategories: ['social', 'promo'] },
    });
    expect(buildConditions(draft)).toEqual({ aiExcludedCategories: ['social', 'promo'] });
    expect(buildConditions({ ...draft, mode: 'direct' })).toEqual({});
  });
  it('round-trips a legacy rule into the new four-section draft defaults', () => {
    const draft = toRoutingDraft(null);
    expect(draft.mode).toBe('ai_organize');
    expect(draft.contentPreset).toBe('smart');
    expect(draft.template).toBe(DEFAULT_MESSAGE_TEMPLATE);

    const payload = buildRoutingPayload({
      ...draft,
      name: '  OTP  ',
      channel: 'tg',
      priority: '5',
    });
    expect(payload).toMatchObject({
      name: 'OTP',
      mode: 'ai_organize',
      contentPreset: 'smart',
      targetChannelAlias: 'tg',
      priority: 5,
      messageTemplate: DEFAULT_MESSAGE_TEMPLATE,
    });
  });

  it('takes the alias from the channel picker and reports the first invalid field', () => {
    const draft = toRoutingDraft(BASE_RULE);
    expect(draft.channel).toBe('qq-work');
    expect(buildRoutingPayload({ ...draft, channel: '  tg  ' }).targetChannelAlias).toBe('tg');

    expect(validateRoutingDraft({ ...draft, name: '  ' })).toBe('name');
    expect(validateRoutingDraft({ ...draft, channel: '   ' })).toBe('channel');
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
    expect(previewAiMode({ ...organize, mode: 'direct' }, true)).toBe('skip');
    expect(previewAiMode({ ...organize, mode: 'ai_filter', contentPreset: 'original' }, true)).toBe(
      'live',
    );
    expect(previewAiMode({ ...organize, contentPreset: 'custom' }, true)).toBe('live');
    expect(previewAiMode({ ...organize, contentPreset: 'summary_original' }, true)).toBe('live');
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

  it('renders the category multi-select and the legacy chip in the drawer', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RoutingRuleForm
          draft={{
            ...toRoutingDraft({
              ...BASE_RULE,
              mode: 'ai_filter',
              conditions: { aiCategories: ['otp'] },
            }),
            aiExcludedCategories: ['promo', 'custom-bucket'],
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
      </MgUiProvider>,
    );
    for (const label of ['验证码', '营销推广', '垃圾消息', '资讯简报']) {
      expect(html).toContain(label);
    }
    // A known alias shows as its canonical label, so only the unknown value keeps a raw chip.
    expect(html).toContain('请改选标准分类');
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
      message: '已同步 0 个频道',
      retry: false,
    });
    expect(channelSyncNotice({ channels: [CHANNEL], stale: true }, t)).toEqual({
      tone: 'warning',
      message: '推送频道暂不可用，展示上次同步结果',
      retry: true,
    });
    expect(
      channelSyncNotice({ channels: [], stale: true, error: 'Gateway request timed out' }, t),
    ).toEqual({
      tone: 'danger',
      message: '无法获取推送频道：Gateway request timed out',
      retry: true,
    });
  });
});

describe('Routing UI surfaces', () => {
  it('renders the rules page as an ordered list with a plain-language subtitle', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RoutingPage />
      </MgUiProvider>,
    );
    expect(html).toContain('路由规则');
    expect(html).toContain('按从上到下的顺序匹配消息');
    expect(html).not.toMatch(/<select[\s>]/i);
  });

  it('renders a compact rule card with the four plain-language facts', () => {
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
          onDelete={() => {}}
        />
      </MgUiProvider>,
    );
    for (const label of ['哪些消息', '如何处理', '发到哪里', '发送内容']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('工作邮箱');
    expect(html).toContain('AI 智能筛选');
    expect(html).toContain('摘要与原文');
    expect(html).toContain('QQ 工作群 (qq-work)');
    expect(html).toContain('运维群 · Telegram Bot（运维 TG Bot）');
    expect(html).toContain('命中后停止');
    // Disabled move-up is reflected in the first card's ordering controls.
    expect(html).toContain('aria-label="上移"');
    expect(html).not.toMatch(/<select[\s>]/i);
  });

  it('renders the drawer in four sections with advanced controls collapsed', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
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
          onSubmit={() => {}}
          onClose={() => {}}
        />
      </MgUiProvider>,
    );
    for (const heading of ['① 哪些消息', '② 如何处理', '③ 发到哪里', '④ 发送内容']) {
      expect(html).toContain(heading);
    }
    expect(html).toContain('AI 智能整理');
    expect(html).toContain('智能摘要');
    expect(html).toContain('效果预览');
    // Advanced settings and keyword filters stay collapsed until opened.
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
    // A smart preset hides the raw template editor.
    expect(html).not.toContain('消息模板');
    // The alias is picked from discovered channels only; there is no free-text alias field.
    expect(html).not.toContain('手动填写别名');
  });

  it('lists the selected channel targets and warns when the channel is gone', () => {
    const channels: ChannelAliasSummary[] = [
      {
        alias: 'qq-work',
        displayName: 'QQ 工作群',
        enabled: true,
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
        </MgUiProvider>,
      );

    const available = render(BASE_RULE);
    expect(available).toContain('推送目标');
    expect(available).toContain('研发群 · QQ 官方 Bot（主用 QQ Bot）');
    expect(available).not.toContain('当前频道不可用');

    const missing = render({ ...BASE_RULE, targetChannelAlias: 'deleted' });
    expect(missing).toContain('当前频道不可用');
  });

  it('warns that direct forwarding ignores AI settings and degrades smart presets', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RoutingRuleForm
          draft={{ ...toRoutingDraft(BASE_RULE), mode: 'direct' }}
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
      </MgUiProvider>,
    );
    expect(html).toContain('直接转发不会调用 AI');
    expect(html).toContain('直接转发时智能摘要会退化为原始消息');
  });

  it('reveals the template editor only for the custom preset', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RoutingRuleForm
          draft={toRoutingDraft({
            ...BASE_RULE,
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
      </MgUiProvider>,
    );
    expect(html).toContain('消息模板');
    expect(html).toContain('{{ai.summary}}');
  });
});
