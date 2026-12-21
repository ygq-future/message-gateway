import { describe, expect, it } from 'bun:test';
import { MgUiProvider, createTranslator } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { AiReadinessProvider } from '../../components/ai/ai-readiness';
import type { AiReadinessState, RoutingRule } from '../../api';
import { RoutingRuleForm } from './RoutingRuleForm';
import { RoutingTargetPicker } from './RoutingTargetPicker';
import {
  buildDestinationOptions,
  buildRoutingSourceOptions,
  describeDestinationDetails,
  destinationStatusWarning,
} from './selection';
import { DEFAULT_MESSAGE_TEMPLATE } from '../../../../defaults';
import { toRoutingDraft } from './model';
import { draftHasSourceConstraint, groupRulesBySource, hasExplicitSourceChoice } from './selection';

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
      { ...BASE_RULE, id: 'r-mailbox', name: '工作邮件', conditions: { mailboxIds: ['mbx-1'] } },
      {
        ...BASE_RULE,
        id: 'r-shared',
        name: '多来源',
        conditions: { sourceKeys: ['github', 'stripe'] },
      },
      {
        ...BASE_RULE,
        id: 'r-webhook',
        name: 'GitHub 通知',
        conditions: { sourceKeys: ['github'] },
      },
      { ...BASE_RULE, id: 'r-all', name: '全部来源', conditions: {} },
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
        ...BASE_RULE,
        id: 'r-mail',
        conditions: { mailboxIds: ['mbx-1'], sourceKeys: ['mail-collector'] },
      },
      { ...BASE_RULE, id: 'r-gone', conditions: { sourceKeys: ['deleted-source'] } },
    ];
    const groups = groupRulesBySource(rules, { mailboxes, sources, t });
    expect(groups.map((group) => group.key)).toEqual(['mailbox:mbx-1', 'webhook:deleted-source']);
    expect(groups[1]!.label).toBe('deleted-source');
  });
});

describe('Routing form simplification', () => {
  const renderForm = (
    overrides: Partial<Parameters<typeof RoutingRuleForm>[0]> = {},
    readiness: AiReadinessState = READY_AI,
  ) =>
    renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AiReadinessProvider initialReadiness={readiness}>
          <RoutingRuleForm
            draft={toRoutingDraft(BASE_RULE)}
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
    const existing = toRoutingDraft(BASE_RULE);
    expect(draftHasSourceConstraint(existing)).toBe(false);
    expect(hasExplicitSourceChoice(existing, true)).toBe(true);
  });

  it('offers real mailbox and webhook sources and keeps filters, advanced and preview collapsed', () => {
    const html = renderForm({
      draft: { ...toRoutingDraft(null), channel: 'qq-work', channels: ['qq-work'] },
      isNewRule: true,
      mailboxes: [{ id: 'mbx-1', name: '工作邮箱', emailAddress: 'work@example.com' }],
      sources: [{ key: 'github', name: 'GitHub', sourceType: 'webhook' }],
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
      sources: [{ key: 'github', name: 'GitHub', sourceType: 'webhook' }],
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
      sources: [{ key: 'github', name: 'GitHub', sourceType: 'webhook' }],
      unavailableMailboxIds: ['gone'],
      unknownSourceKeys: ['removed'],
      sourceTypeLabel: () => 'Webhook',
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
      description: 'github · Webhook',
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
      draft: toRoutingDraft({ ...BASE_RULE, conditions: { sourceTypes: ['email'] } }),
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
        ...BASE_RULE,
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
      ...READY_AI,
      ready: false,
      canEnableMaster: false,
      masterEnabled: false,
      reason: 'untested_providers',
    };
    const html = renderForm(
      {
        draft: toRoutingDraft({
          ...BASE_RULE,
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
