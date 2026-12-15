import { describe, expect, it } from 'bun:test';
import { MgUiProvider, createTranslator } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RoutingRule } from './api';
import { RoutingRuleForm } from './components/RoutingRuleForm';
import { DEFAULT_MESSAGE_TEMPLATE } from '../../defaults';
import {
  buildConditions,
  buildRoutingPayload,
  countUpgradableRules,
  draftChannelAlias,
  isLegacyDefaultTemplate,
  previewAiMode,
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
  maskPushContent: false,
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
};

describe('Routing rule plain-language summary', () => {
  it('describes which messages, how, where and what for a filtered mail rule', () => {
    const rule: RoutingRule = {
      ...BASE_RULE,
      mode: 'ai_filter',
      contentPreset: 'summary_original',
      maskPushContent: true,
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
    expect(summary.extras).toContain('命中后停止');
    expect(summary.extras).toContain('推送脱敏');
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
  it('round-trips a legacy rule into the new four-section draft defaults', () => {
    const draft = toRoutingDraft(null);
    expect(draft.mode).toBe('ai_organize');
    expect(draft.contentPreset).toBe('smart');
    expect(draft.template).toBe(DEFAULT_MESSAGE_TEMPLATE);

    const payload = buildRoutingPayload(
      { ...draft, name: '  OTP  ', channel: 'tg', priority: '5' },
      'tg',
    );
    expect(payload).toMatchObject({
      name: 'OTP',
      mode: 'ai_organize',
      contentPreset: 'smart',
      targetChannelAlias: 'tg',
      priority: 5,
      messageTemplate: DEFAULT_MESSAGE_TEMPLATE,
    });
  });

  it('prefers the manual alias and reports the first invalid field', () => {
    const draft = { ...toRoutingDraft(BASE_RULE), manualChannel: ' tg-manual ' };
    expect(draftChannelAlias(draft)).toBe('tg-manual');

    expect(validateRoutingDraft({ ...draft, name: '  ' }, 'tg')).toBe('name');
    expect(validateRoutingDraft({ ...draft, channel: '', manualChannel: '' }, '')).toBe('channel');
    expect(validateRoutingDraft({ ...draft, priority: '-1' }, 'tg')).toBe('priority');
    expect(validateRoutingDraft(draft, 'tg')).toBeNull();
  });

  it('persists the template verbatim and requires text only for the custom preset', () => {
    const custom = { ...toRoutingDraft(BASE_RULE), contentPreset: 'custom' as const };
    expect(validateRoutingDraft({ ...custom, template: '   ' }, 'qq-work')).toBe('template');
    expect(validateRoutingDraft({ ...custom, template: '{{ai.summary}}' }, 'qq-work')).toBeNull();
    // A non-custom preset keeps the stored template so switching back restores it.
    expect(
      validateRoutingDraft({ ...custom, contentPreset: 'smart', template: '' }, 'q'),
    ).toBeNull();
    expect(
      buildRoutingPayload(
        { ...custom, contentPreset: 'smart', template: '  {{event.title}}  ' },
        'q',
      ).messageTemplate,
    ).toBe('  {{event.title}}  ');
  });

  it('keeps the legacy aiPolicy override coherent with the chosen mode', () => {
    expect(syncAiPolicy('direct', 'force_on')).toBe('skip_fast_path');
    expect(syncAiPolicy('ai_organize', 'skip_fast_path')).toBe('inherit');
    expect(syncAiPolicy('ai_filter', 'skip_fast_path')).toBe('inherit');
    expect(syncAiPolicy('ai_organize', 'inherit')).toBe('inherit');
    expect(syncAiPolicy('ai_filter', 'force_on')).toBe('force_on');

    const direct = buildRoutingPayload(
      { ...toRoutingDraft(BASE_RULE), mode: 'direct', aiPolicy: 'force_on' },
      'qq-work',
    );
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
