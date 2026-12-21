import { describe, expect, it } from 'bun:test';
import { createTranslator, MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { GUARD_FAST_POLL_MS, GUARD_IDLE_POLL_MS, GUARD_TEST_LIMIT } from '../../defaults';
import type { GuardInstallation, GuardStatus, GuardTestResult } from '../../guard';
import type { AiFailureItem, AuditListItem, DryRunResult, MailDedupMatch } from './api';
import { App } from './App';
import { AuditDedupSummary, AuditEnvelopeSection } from './components/AuditEnvelope';
import {
  AiFailureHistoryList,
  type AiFailureHistoryViewProps,
} from './components/ai-failure-history-list';
import {
  GuardCardView,
  type GuardCardHandlers,
  type GuardCardViewProps,
} from './components/GuardCardView';
import { GuardInstallationPanel } from './components/GuardInstallationPanel';
import { GuardTestPanelView, type GuardTestPanelViewProps } from './components/GuardTestPanel';
import { StageTimeline } from './components/dry-run/StageTimeline';
import {
  EMPTY_GUARD_DRAFT,
  INITIAL_GUARD_TEST_STATE,
  downloadPercent,
  formatBytes,
  guardDisplayState,
  guardDraftFromSettings,
  guardPollInterval,
  guardRetryAvailable,
  guardRetryToastKey,
  guardSettingsFromDraft,
  guardTestReducer,
  type GuardBusy,
} from './guard-model';
import { AiPage } from './pages/AiPage';
import { AuditMessageCell } from './chat/MessageDeliveryList';
import { AuditsPage } from './pages/AuditsPage';
import { DryRunPage } from './pages/DryRunPage';
import { RedactionPage } from './pages/RedactionPage';
import { RoutingPage } from './pages/RoutingPage';
import { SettingsPage } from './pages/SettingsPage';
import { RecentMessageRow, RecentMessagesSection, SourcesPage } from './pages/SourcesPage';
import {
  RedactionHistoryList,
  type RedactionHistoryViewProps,
} from './components/redaction-history-list';
import type { RedactionMappingItem } from './api';
import {
  aiTokenTotal,
  auditMessageDisplay,
  auditRecipientLabel,
  auditSenderLabel,
  auditSourceDetail,
  auditStatusBadge,
  formatCounter,
  formatTokenCount,
  placeholderSegments,
  providerStatsView,
  restorationSegments,
} from './presentation';

const SAMPLE_RESULT: DryRunResult = {
  ok: true,
  sourceKey: 'android-sms',
  sourceName: 'Android SMS',
  aiMode: 'mock',
  importedFromAuditId: null,
  warnings: [],
  stages: {
    ingress: {
      origin: 'hook',
      sourceKey: 'android-sms',
      sourceName: 'Android SMS',
      contentType: 'application/json',
      receivedAt: '2026-12-11T01:00:01.000Z',
      bodyBytes: 42,
      rawPayload: 'provided',
      headers: { 'content-type': 'application/json' },
    },
    normalized: {
      event: {
        schemaVersion: 1,
        eventId: 'evt-dry-1',
        idempotencyKey: 'idem-dry-1',
        sourceType: 'sms',
        sourceKey: 'android-sms',
        occurredAt: '2026-12-11T01:00:00.000Z',
        receivedAt: '2026-12-11T01:00:01.000Z',
        sender: { address: '+10086' },
        title: '',
        content: 'Your verification code is 654321',
        tags: [],
        metadata: {},
      },
    },
    redaction: {
      aiSafePayload: {
        eventId: 'evt-dry-1',
        sourceType: 'sms',
        sourceKey: 'android-sms',
        occurredAt: '2026-12-11T01:00:00.000Z',
        receivedAt: '2026-12-11T01:00:01.000Z',
        title: '',
        content: 'Your verification code is {{OTP_abc123}}',
        sender: { address: '+10086' },
      },
      reports: [
        {
          field: 'content',
          spans: [
            {
              start: 27,
              end: 33,
              type: 'OTP',
              placeholder: '{{OTP_abc123}}',
              ruleId: 'builtin:cn-otp-context',
              ruleKey: 'cn-otp-context',
            },
          ],
        },
      ],
      totalHits: 1,
    },
    ai: {
      status: 'ok',
      policy: 'inherit',
      providerId: 'provider-1',
      latencyMs: 12,
      externalRequestMade: false,
      tokenUsage: { totalTokens: 8 },
      rawOutput: {
        shouldNotify: true,
        urgency: 'high',
        category: 'otp',
        title: '',
        summary: 'Code {{OTP_abc123}}',
        keyPoints: [],
        actions: [],
        reason: 'time-sensitive',
        tags: [],
      },
      output: {
        shouldNotify: true,
        urgency: 'high',
        category: 'otp',
        title: '',
        summary: 'Code 654321',
        keyPoints: [],
        actions: [],
        reason: 'time-sensitive',
        tags: [],
      },
      error: null,
    },
    routing: {
      suppressed: false,
      suppressionReason: null,
      matchedRules: [
        {
          id: 'rule-1',
          name: 'Alert route',
          priority: 0,
          stopOnMatch: true,
          aiPolicy: 'inherit',
          aiFailureFallback: 'forward_original',
          channelAlias: 'alerts',
        },
      ],
      previews: [
        {
          id: 'rule-1',
          name: 'Alert route',
          priority: 0,
          stopOnMatch: true,
          aiPolicy: 'inherit',
          aiFailureFallback: 'forward_original',
          channelAlias: 'alerts',
          wouldDispatch: true,
          dispatchId: 'dispatch-1',
          content: 'Code 654321',
          urgency: 'high',
        },
      ],
    },
  },
  restoration: {
    summary: {
      text: 'Code 654321',
      restoredCount: 1,
      corrupted: [],
      spans: [{ start: 5, end: 19, placeholder: '{{OTP_abc123}}', type: 'OTP', restoredLength: 6 }],
    },
    reason: null,
    tags: [],
  },
};

const SURFACES = [
  <App key="app" />,
  <SourcesPage key="sources" />,
  <RedactionPage key="redaction" />,
  <AiPage key="ai" />,
  <RoutingPage key="routing" />,
  <DryRunPage key="dry-run" seed={null} />,
  <AuditsPage key="audits" onImportAudit={() => {}} />,
  <SettingsPage key="settings" />,
];

const HISTORY_ITEMS: RedactionMappingItem[] = [
  {
    id: 'map-1',
    eventId: 'evt-1',
    auditId: 'audit-1',
    sourceKey: 'inbox',
    field: 'content',
    placeholder: '{{OTP_abc123}}',
    placeholderType: 'OTP',
    ruleId: 'builtin:cn-otp-context',
    ruleKey: 'cn-otp-context',
    spanStart: 4,
    spanEnd: 16,
    context: '验证码 {{OTP_abc123}}，5 分钟内有效。',
    restorationStatus: 'restored',
    createdAt: 1_700_000_000_000,
    expiresAt: 1_700_604_800_000,
  },
  {
    id: 'map-2',
    eventId: 'evt-2',
    auditId: null,
    sourceKey: 'inbox',
    field: 'sender.address',
    placeholder: '{{EMAIL_def456}}',
    placeholderType: 'EMAIL',
    ruleId: 'builtin:email-address',
    ruleKey: 'email-address',
    spanStart: 7,
    spanEnd: 21,
    context: 'sender {{EMAIL_def456}}',
    restorationStatus: 'corrupted',
    createdAt: 1_700_000_100_000,
    expiresAt: 1_700_604_800_000,
  },
];

const FAILURE_ITEMS: AiFailureItem[] = [
  {
    id: 'fail-1',
    providerId: 'node-1',
    providerName: 'DeepSeek 主节点',
    model: 'deepseek-chat',
    kind: 'analysis',
    status: 'http_error',
    eventId: 'evt-1',
    sourceKey: 'inbox',
    httpStatus: 503,
    latencyMs: 812,
    error: 'AI provider responded with HTTP 503',
    hasResponse: true,
    createdAt: 1_700_000_000_000,
    expiresAt: 1_700_604_800_000,
  },
  {
    id: 'fail-2',
    providerId: 'node-1',
    providerName: 'DeepSeek 主节点',
    model: 'deepseek-chat',
    kind: 'probe',
    status: 'parse_error',
    eventId: null,
    sourceKey: null,
    httpStatus: 200,
    latencyMs: 431,
    error: 'Provider replied but the body was not the expected JSON object',
    hasResponse: true,
    createdAt: 1_700_000_100_000,
    expiresAt: 1_700_604_800_000,
  },
];

function failureProps(
  overrides: Partial<AiFailureHistoryViewProps> = {},
): AiFailureHistoryViewProps {
  return {
    items: FAILURE_ITEMS,
    total: 2,
    offset: 0,
    loading: false,
    error: null,
    detail: null,
    deleting: false,
    onToggleDetail: () => {},
    onDeleteOne: () => {},
    onPageChange: () => {},
    ...overrides,
  };
}

function historyProps(
  overrides: Partial<RedactionHistoryViewProps> = {},
): RedactionHistoryViewProps {
  return {
    items: HISTORY_ITEMS,
    total: 2,
    offset: 0,
    loading: false,
    error: null,
    reveal: null,
    revealingId: null,
    compare: null,
    selected: new Set<string>(),
    clearing: false,
    onToggleRow: () => {},
    onToggleAll: () => {},
    onPageChange: () => {},
    onReveal: () => {},
    onHide: () => {},
    onCompareAudit: () => {},
    onDeleteOne: () => {},
    onDeleteSelected: () => {},
    onDeleteFiltered: () => {},
    ...overrides,
  };
}

describe('redaction history view', () => {
  it('hides originals until an explicit reveal and shows rule, context and restoration status', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RedactionHistoryList {...historyProps()} />
      </MgUiProvider>,
    );

    expect(html).toContain('{{OTP_abc123}}');
    expect(html).toContain('cn-otp-context');
    expect(html).toContain('5 分钟内有效');
    expect(html).toContain('已还原');
    expect(html).toContain('占位符损坏');
    expect(html).toContain('audit-1');
    expect(html).toContain('尚未关联审计');
    expect(html).toContain('显示原文');
    expect(html).toContain('对比审计快照');
    // The damaged marker only exists for the corrupted row, so the operator notice is visible.
    expect(html).toContain('占位符损坏');
    expect(html).not.toContain('482913');
  });

  it('renders the decrypted original only for the revealed row and hides it again on request', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RedactionHistoryList {...historyProps({ reveal: { id: 'map-1', value: '482913' } })} />
      </MgUiProvider>,
    );
    expect(html).toContain('482913');
    expect(html).toContain('隐藏原文');
    expect(html).toContain('仅本机可见');
  });

  it('localizes history labels and keeps retention options readable in English', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="dark">
        <RedactionHistoryList
          {...historyProps({ items: [], total: 0, reveal: { id: 'map-1', value: '482913' } })}
        />
      </MgUiProvider>,
    );
    expect(html).toContain('Select this page');
    expect(html).toContain('No record matches the current filters.');
    expect(html).toContain('Delete all matching (0)');
  });
});

describe('AI failure history view', () => {
  it('shows failure metadata while keeping prompts sealed until a row is opened', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AiFailureHistoryList {...failureProps()} />
      </MgUiProvider>,
    );
    expect(html).toContain('HTTP 错误');
    expect(html).toContain('流水线分析');
    expect(html).toContain('连通性测试');
    expect(html).toContain('AI provider responded with HTTP 503');
    expect(html).toContain('evt-1');
    expect(html).toContain('查看详情');
    // Nothing decrypted is rendered until the operator opens a record.
    expect(html).not.toContain('完整系统提示词');
    expect(html).not.toContain('bad gateway');
  });

  it('renders the decrypted prompt, user message and raw response for the opened row', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AiFailureHistoryList
          {...failureProps({
            detail: {
              id: 'fail-1',
              loading: false,
              failure: {
                ...FAILURE_ITEMS[0]!,
                systemPrompt: 'You triage personal notifications.',
                userMessage: '{"text":"验证码 {{OTP_abc}}"}',
                rawResponse: '{"error":"upstream exploded"}',
              },
            },
          })}
        />
      </MgUiProvider>,
    );
    expect(html).toContain('完整系统提示词');
    expect(html).toContain('已发送的用户消息（已脱敏）');
    expect(html).toContain('{{OTP_abc}}');
    expect(html).toContain('upstream exploded');
    expect(html).toContain('收起详情');
  });

  it('localizes the failure history and hides it behind an explicit empty state', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="dark">
        <AiFailureHistoryList {...failureProps({ items: [], total: 0 })} />
      </MgUiProvider>,
    );
    expect(html).toContain('No failed requests');
    expect(html).toContain('A failed AI request is recorded here automatically.');
    expect(html).toContain('Page 1 of 1');
  });
});

describe('Webhook Hub Slice 08 Web UI contracts', () => {
  it('renders every console page without raw native controls', () => {
    for (const surface of SURFACES) {
      const html = renderToStaticMarkup(
        <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
          {surface}
        </MgUiProvider>,
      );
      expect(html.length).toBeGreaterThan(20);
      expect(html).not.toMatch(/<select[\s>]/i);
      expect(html).not.toMatch(/<input[^>]+type="number"/i);
      const checkboxTags = html.match(/<input[^>]+type="checkbox"[^>]*>/gi) ?? [];
      for (const tag of checkboxTags) {
        expect(tag).toContain('aria-hidden="true"');
      }
    }
  });

  it('keeps mail polling alongside one message history', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="dark">
        <AuditsPage onImportAudit={() => {}} />
      </MgUiProvider>,
    );
    expect(html).toContain('邮箱同步');
    expect(html).toContain('消息记录');
    expect(html).not.toContain('投递与死信');
    expect(html).not.toContain('审计日志');
  });

  it('renders every console page with bilingual headers', () => {
    const zhTitles = [
      '我的消息源',
      '隐私脱敏',
      'AI 节点',
      '通知规则',
      'Dry-Run 模拟台',
      '消息记录',
      '系统设置',
    ];
    SURFACES.slice(1).forEach((surface, index) => {
      const html = renderToStaticMarkup(
        <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
          {surface}
        </MgUiProvider>,
      );
      expect(html).toContain(zhTitles[index] ?? '');
    });

    const enHtml = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="dark">
        <SourcesPage />
      </MgUiProvider>,
    );
    expect(enHtml).toContain('My sources');
  });

  it('renders the 5-stage Dry-Run timeline with redaction, restoration and dispatch preview', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <StageTimeline result={SAMPLE_RESULT} />
      </MgUiProvider>,
    );
    for (const title of ['入站', '标准化', '脱敏', 'AI', '路由', '本地可逆还原']) {
      expect(html).toContain(title);
    }
    expect(html).toContain('Alert route');
    expect(html.indexOf('推送正文')).toBeLessThan(html.indexOf('标准化事件'));
    expect(html).toContain('模型原始回复');
    expect(html).toContain('本地还原输出');
    expect(html).not.toMatch(/<details\b[^>]*\bopen\b/);
    expect(html).toContain('自动换行');
    expect(html).toContain('overflow-x-auto whitespace-pre');
    expect(html).toContain('将派发');
    expect(html).toContain('Code 654321');
    expect(html).toContain('8');
    expect(html).toContain('{{OTP_abc123}}');
  });

  it('reports a dry-run filter decision separately from an unmatched event', () => {
    const render = (suppressionReason: string | null) => {
      const result: DryRunResult = {
        ...SAMPLE_RESULT,
        stages: {
          ...SAMPLE_RESULT.stages,
          routing: {
            suppressed: !!suppressionReason,
            suppressionReason,
            matchedRules: [],
            previews: [],
          },
        },
      };
      return renderToStaticMarkup(
        <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
          <StageTimeline result={result} />
        </MgUiProvider>,
      );
    };
    expect(render(null)).toContain('没有匹配的通知规则');
    expect(render('ai_should_notify_false')).toContain('AI 建议不通知');
    const filtered = render('ai_urgency_filtered');
    expect(filtered).toContain('紧急度不符合推送条件');
    expect(filtered).not.toContain('没有匹配的通知规则');
    expect(filtered).not.toContain('命中 0 条规则');
  });

  it('projects per-node counters and their success rate for the AI node table', () => {
    expect(formatCounter(1_234_567, 'en-US')).toBe('1,234,567');
    expect(formatCounter(-3, 'en-US')).toBe('0');
    expect(formatCounter(Number.NaN, 'en-US')).toBe('0');

    expect(formatTokenCount(0, 'en-US')).toEqual({ compact: '0', exact: '0' });
    expect(formatTokenCount(999, 'en-US')).toEqual({ compact: '999', exact: '999' });
    expect(formatTokenCount(1000, 'en-US')).toEqual({ compact: '1K', exact: '1,000' });
    expect(formatTokenCount(1_234, 'en-US')).toEqual({ compact: '1.2K', exact: '1,234' });
    expect(formatTokenCount(123_456, 'en-US')).toEqual({ compact: '123.5K', exact: '123,456' });
    expect(formatTokenCount(999_950, 'en-US')).toEqual({ compact: '1M', exact: '999,950' });
    expect(formatTokenCount(1_234_567, 'en-US')).toEqual({
      compact: '1.2M',
      exact: '1,234,567',
    });
    expect(formatTokenCount(1_234_567_890, 'en-US')).toEqual({
      compact: '1.2B',
      exact: '1,234,567,890',
    });
    expect(formatTokenCount(-3, 'en-US')).toEqual({ compact: '0', exact: '0' });
    expect(formatTokenCount(Number.NaN, 'en-US')).toEqual({ compact: '0', exact: '0' });
    expect(aiTokenTotal(undefined)).toBe(0);
    expect(aiTokenTotal({ promptTokens: 120, completionTokens: 30 })).toBe(150);
    expect(aiTokenTotal({ promptTokens: 120, completionTokens: 30, totalTokens: 100 })).toBe(100);

    const unused = providerStatsView(
      {
        analysisCount: 0,
        successCount: 0,
        failureCount: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        updatedAt: null,
      },
      'en-US',
    );
    expect(unused).toEqual({
      analysisCount: '0',
      totalTokens: '0',
      totalTokensExact: '0',
      successPercent: undefined,
      successTone: undefined,
      empty: true,
    });

    // A failed attempt still consumed input tokens, so tokens never follow the attempt count.
    const used = providerStatsView(
      {
        analysisCount: 2,
        successCount: 1,
        failureCount: 1,
        promptTokens: 900,
        completionTokens: 100,
        totalTokens: 1000,
        updatedAt: '2026-12-11T00:00:00.000Z',
      },
      'en-US',
    );
    expect(used.analysisCount).toBe('2');
    expect(used.totalTokens).toBe('1K');
    expect(used.totalTokensExact).toBe('1,000');
    expect(used.successPercent).toBe('50%');
    expect(used.successTone).toBe('warning');
    expect(used.empty).toBe(false);

    const large = providerStatsView(
      {
        analysisCount: 3,
        successCount: 3,
        failureCount: 0,
        promptTokens: 1_000_000,
        completionTokens: 234_567,
        totalTokens: 1_234_567,
        updatedAt: '2026-12-11T00:00:00.000Z',
      },
      'en-US',
    );
    expect(large.totalTokens).toBe('1.2M');
    expect(large.totalTokensExact).toBe('1,234,567');
    expect(large.successPercent).toBe('100%');
    expect(large.successTone).toBe('success');
  });

  it('splits protected and restored text at placeholder boundaries', () => {
    const redacted = placeholderSegments('Code {{OTP_abc123}} now');
    expect(redacted.map((segment) => segment.kind)).toEqual(['plain', 'redacted', 'plain']);
    expect(redacted[1]?.text).toBe('{{OTP_abc123}}');

    const restored = restorationSegments('Code 654321 now', [
      { start: 5, end: 19, placeholder: '{{OTP_abc123}}', type: 'OTP', restoredLength: 6 },
    ]);
    expect(restored.map((segment) => segment.kind)).toEqual(['plain', 'restored', 'plain']);
    expect(restored[1]?.text).toBe('654321');
    expect(restored[2]?.text).toBe(' now');
  });

  it('distinguishes post-rule filter statuses from unmatched events in badges and filters', () => {
    const tZh = createTranslator('zh-CN');
    const tEn = createTranslator('en-US');
    expect(auditStatusBadge('unrouted', 'collected_only', tZh)).toMatchObject({
      label: '未匹配规则',
      outcome: false,
    });
    expect(auditStatusBadge('ai_should_notify_false', 'ignored', tZh).label).toBe(
      'AI 判定无需通知',
    );
    expect(auditStatusBadge('ai_urgency_filtered', 'ignored', tZh).label).toBe('紧急度不足');
    expect(auditStatusBadge('ai_category_filtered', 'ignored', tZh).label).toBe('分类被过滤');
    expect(auditStatusBadge('ai_condition_filtered', 'ignored', tZh).label).toBe('AI 条件不匹配');
    expect(auditStatusBadge('ignored_topic', 'ignored', tZh).label).toBe('命中忽略主题');
    expect(auditStatusBadge('dispatch_failed', 'failed', tZh)).toMatchObject({
      label: '派发失败',
      outcome: false,
    });
    expect(auditStatusBadge('dispatched', 'delivered', tZh)).toMatchObject({
      label: '已送达',
      outcome: true,
    });
    expect(auditStatusBadge('ai_should_notify_false', 'ignored', tEn).label).toBe(
      'AI: no notification',
    );
  });

  it('renders deduplicated audit status, origins and rule in both locales', () => {
    const match: MailDedupMatch = {
      firstEventId: 'evt-original',
      firstAccountId: 'acct-original',
      accountId: 'acct-current',
      mode: 'normalized',
      scope: 'groups',
      groupName: 'Work group',
      windowMinutes: 30,
      stripForwardHeaders: true,
    };
    const zh = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AuditDedupSummary match={match} />
      </MgUiProvider>,
    );
    expect(zh).toContain('邮件正文去重');
    expect(zh).toContain('evt-original');
    expect(zh).toContain('acct-original');
    expect(zh).toContain('acct-current');
    expect(zh).toContain('Work group');
    expect(zh).toContain('归一化匹配');
    expect(zh).toContain('指定分组');
    expect(zh).toContain('30 分钟窗口');
    expect(zh).toContain('已忽略');

    const en = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="dark">
        <AuditDedupSummary match={match} />
      </MgUiProvider>,
    );
    expect(en).toContain('Mail body dedup');
    expect(en).toContain('Normalized match');
    expect(en).toContain('Group');
    expect(en).toContain('30-minute window');
    expect(en).toContain('Stripped');
  });

  it('projects historical dedup references without inferring recipient or first mailbox', () => {
    const historical: AuditListItem = {
      id: 'audit-dup',
      eventId: 'evt-dup',
      sourceKey: 'mail-collector',
      sourceType: 'email',
      origin: 'internal',
      status: 'deduplicated',
      aiStatus: 'skipped',
      occurredAt: '2026-12-11T01:00:00.000Z',
      receivedAt: '2026-12-11T01:00:01.000Z',
      createdAt: 1_700_000_000_000,
      hasRawPayload: false,
      subject: '',
      senderName: null,
      senderAddress: null,
      recipientName: null,
      recipientAddress: null,
      sourceMailbox: null,
      sourceMailboxAddress: null,
      sourceFolder: null,
      sourceAccountId: 'acct-collect',
      dedupReference: {
        eventId: 'evt-first',
        available: true,
        subject: 'First email subject',
        senderName: 'First Sender',
        senderAddress: '{{EMAIL_first}}',
      },
      dedupMailbox: {
        accountId: 'acct-collect',
        name: 'Collecting Mailbox',
        address: '{{EMAIL_collect}}',
      },
    };
    expect(auditMessageDisplay(historical)).toMatchObject({
      subject: 'First email subject',
      subjectIsReference: true,
      sender: 'First Sender <{{EMAIL_first}}>',
      senderIsReference: true,
      recipient: '',
      mailbox: 'Collecting Mailbox <{{EMAIL_collect}}>',
      mailboxIsFromAccount: true,
      referenceAvailable: true,
      referenceMissing: false,
    });
    expect(auditSourceDetail({ ...historical, sourceFolder: 'INBOX' })).toBe(
      'Collecting Mailbox <{{EMAIL_collect}}> · INBOX',
    );

    const missing: AuditListItem = {
      ...historical,
      dedupReference: {
        eventId: 'evt-pruned',
        available: false,
        subject: '',
        senderName: null,
        senderAddress: null,
      },
      dedupMailbox: { accountId: 'acct-deleted', name: null, address: null },
    };
    expect(auditMessageDisplay(missing)).toMatchObject({
      subject: '',
      sender: '',
      recipient: '',
      mailbox: 'acct-deleted',
      referenceAvailable: false,
      referenceMissing: true,
    });

    const owned: AuditListItem = {
      ...historical,
      subject: 'Own subject',
      senderName: 'Own Sender',
      senderAddress: '{{EMAIL_own}}',
      recipientName: 'Own Recipient',
      recipientAddress: '{{EMAIL_recipient}}',
    };
    expect(auditMessageDisplay(owned)).toMatchObject({
      subject: 'Own subject',
      subjectIsReference: false,
      sender: 'Own Sender <{{EMAIL_own}}>',
      senderIsReference: false,
      recipient: 'Own Recipient <{{EMAIL_recipient}}>',
      mailbox: 'Collecting Mailbox <{{EMAIL_collect}}>',
    });

    const sameMailbox = {
      ...owned,
      recipientName: null,
      recipientAddress: 'inbox@example.org',
      sourceMailboxAddress: 'inbox@example.org',
    };
    const rows = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AuditMessageCell item={sameMailbox} />
        <RecentMessageRow message={sameMailbox} source="inbox@example.org" />
      </MgUiProvider>,
    );
    expect(rows.replace(/<[^>]*>/g, '').match(/inbox@example\.org/g)).toHaveLength(1);
    expect(rows).not.toContain('收件人');
    expect(rows).toContain('Own Sender');

    const zhList = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AuditMessageCell item={historical} />
      </MgUiProvider>,
    );
    expect(zhList).toContain('首封主题：First email subject');
    expect(zhList).toContain('首封发件人：First Sender &lt;{{EMAIL_first}}&gt;');
    expect(zhList).not.toContain('收件人');
    expect(zhList).not.toContain('First Mailbox');

    const enList = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="dark">
        <AuditMessageCell item={historical} />
      </MgUiProvider>,
    );
    expect(enList).toContain('First-email subject: First email subject');
    expect(enList).toContain('First-email sender: First Sender &lt;{{EMAIL_first}}&gt;');

    const zhDetail = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AuditEnvelopeSection audit={historical} />
      </MgUiProvider>,
    );
    expect(zhDetail).toContain('首封主题：First email subject');
    expect(zhDetail).toContain('Collecting Mailbox &lt;{{EMAIL_collect}}&gt;');
    expect(zhDetail).not.toContain('收件人');
    expect(zhDetail).not.toContain('First Mailbox');

    const zhRecent = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RecentMessageRow message={historical} source="Collecting Mailbox <{{EMAIL_collect}}>" />
      </MgUiProvider>,
    );
    expect(zhRecent).toContain('首封主题：First email subject');
    expect(zhRecent).toContain('首封发件人：First Sender &lt;{{EMAIL_first}}&gt;');
    expect(zhRecent).toContain('Collecting Mailbox &lt;{{EMAIL_collect}}&gt;');
    expect(zhRecent).not.toContain('First Mailbox');
    expect(zhRecent).not.toContain('→');
    expect(zhRecent).toContain('已去重');

    const expandedRecent = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RecentMessagesSection
          recent={[historical]}
          sources={[]}
          summaryError={false}
          collapsed={false}
        />
      </MgUiProvider>,
    );
    expect(expandedRecent).toContain('aria-expanded="true"');
    expect(expandedRecent).toContain('title="收起最近消息"');
    expect(expandedRecent).toContain('查看全部');
    expect(expandedRecent).not.toMatch(/class="mg-disclosure"[^>]*inert/);

    const collapsedRecent = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RecentMessagesSection recent={[historical]} sources={[]} summaryError={false} collapsed />
      </MgUiProvider>,
    );
    expect(collapsedRecent).toContain('aria-expanded="false"');
    expect(collapsedRecent).toContain('title="展开最近消息"');
    expect(collapsedRecent).toMatch(/class="mg-disclosure"[^>]*inert=""/);

    const match: MailDedupMatch = {
      firstEventId: 'evt-first',
      firstAccountId: 'acct-first',
      accountId: 'acct-collect',
      mode: 'normalized',
      scope: 'all',
      windowMinutes: 30,
      stripForwardHeaders: true,
    };
    const zhSummary = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AuditDedupSummary
          match={match}
          reference={historical.dedupReference}
          mailbox={historical.dedupMailbox}
        />
      </MgUiProvider>,
    );
    expect(zhSummary).toContain('首封主题');
    expect(zhSummary).toContain('First email subject');
    expect(zhSummary).toContain('首封发件人');
    expect(zhSummary).toContain('First Sender &lt;{{EMAIL_first}}&gt;');
    expect(zhSummary).toContain('Collecting Mailbox &lt;{{EMAIL_collect}}&gt;');
    expect(zhSummary).toContain('acct-collect');
    expect(zhSummary).toContain('acct-first');

    const missingSummary = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="dark">
        <AuditDedupSummary
          match={match}
          reference={missing.dedupReference}
          mailbox={missing.dedupMailbox}
        />
      </MgUiProvider>,
    );
    expect(missingSummary).toContain('First-email record is unavailable');
    expect(missingSummary).toContain('acct-deleted');
  });
});

const GUARD_STATUS: GuardStatus = {
  settings: { enabled: true, threshold: 0.8, idleMs: 300_000 },
  state: 'ready',
  installed: true,
  receivedBytes: 0,
  totalBytes: 0,
  error: null,
};

const GUARD_INSTALLATION: GuardInstallation = {
  directory: '/srv/webhook-hub/data/models/astrlink-guard/7216b6a3b897ef903d4b1ba367ae6fb95b0fa5e4',
  files: [
    {
      name: 'tokenizer.json',
      size: 1_234_567,
      url: 'https://huggingface.co/QuantumNous/astrlink-guard/resolve/rev/tokenizer.json',
    },
    {
      name: 'model_int8.onnx',
      size: 10_485_760,
      url: 'https://huggingface.co/QuantumNous/astrlink-guard/resolve/rev/model_int8.onnx',
    },
    {
      name: 'model_int8.onnx_data',
      size: 30_000_000,
      url: 'https://huggingface.co/QuantumNous/astrlink-guard/resolve/rev/model_int8.onnx_data',
    },
  ],
};

const GUARD_TEST_RESULT: GuardTestResult = {
  text: '你好，{{NAME_abc123}}，请联系 {{PHONE_def456}}。',
  spans: [
    {
      start: 3,
      end: 11,
      type: 'NAME',
      placeholder: '{{NAME_abc123}}',
      ruleId: 'astrlink-guard:name',
      ruleKey: 'astrlink-guard-name',
    },
    {
      start: 16,
      end: 27,
      type: 'PHONE',
      placeholder: '{{PHONE_def456}}',
      ruleId: 'astrlink-guard:phone',
      ruleKey: 'astrlink-guard-phone',
    },
  ],
};

describe('AstrLink Guard redaction card', () => {
  const handlers = (): GuardCardHandlers => ({
    refresh: () => {},
    toggleEnabled: () => {},
    changeDraft: () => {},
    save: () => {},
    download: () => {},
    install: () => {},
    retry: () => {},
    copyDirectory: () => {},
    setTestOpen: () => {},
    requestDelete: () => {},
    cancelDelete: () => {},
    confirmDelete: () => {},
    retryDelete: () => {},
  });

  const renderGuard = (status: GuardStatus, extra: Partial<GuardCardViewProps> = {}) =>
    renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <GuardCardView
          status={status}
          draft={guardDraftFromSettings(status.settings)}
          installation={null}
          installationError={null}
          busy={null}
          refreshing={false}
          loadError={null}
          draftError={null}
          deleting={false}
          testOpen={false}
          testPanel={null}
          handlers={handlers()}
          {...extra}
        />
      </MgUiProvider>,
    );

  const renderTestPanel = (extra: Partial<GuardTestPanelViewProps> = {}) =>
    renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <GuardTestPanelView
          value=""
          busy={false}
          result={null}
          error={null}
          onChange={() => {}}
          onRun={() => {}}
          onClose={() => {}}
          {...extra}
        />
      </MgUiProvider>,
    );

  const renderInstallation = (busy: GuardBusy) =>
    renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <GuardInstallationPanel
          installation={GUARD_INSTALLATION}
          installationError={null}
          busy={busy}
          onDownload={() => {}}
          onInstall={() => {}}
          onCopyDirectory={() => {}}
        />
      </MgUiProvider>,
    );

  const buttonLabels = (html: string) =>
    Array.from(html.matchAll(/<button\b[^>]*>(.*?)<\/button>/gs), ([button]) =>
      button.replace(/<[^>]+>/g, '').trim(),
    );

  const switchTags = (html: string) => html.match(/<span[^>]*role="switch"[^>]*>/g) ?? [];

  const actionButtons = (html: string) =>
    Array.from(html.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs), (match) => {
      const attrs = match[1] ?? '';
      const inner = match[2] ?? '';
      return {
        busy: attrs.includes('aria-busy="true"'),
        disabled: attrs.includes('disabled'),
        label: inner.replace(/<[^>]+>/g, '').trim(),
      };
    });

  it('offers automatic and manual installation before the switch can be enabled', () => {
    const html = renderGuard(
      {
        ...GUARD_STATUS,
        state: 'missing',
        installed: false,
        settings: { ...GUARD_STATUS.settings, enabled: false },
      },
      { installation: GUARD_INSTALLATION },
    );

    expect(html).toContain('未安装');
    expect(switchTags(html)[0]).toContain('data-disabled=""');
    expect(html).toContain('自动下载');
    expect(html).toContain('手动安装');
    expect(html).toContain(GUARD_INSTALLATION.directory);
    expect(html).toContain('复制目录');
    expect(html).toContain('tokenizer.json');
    expect(html).toContain('1.2 MB');
    expect(html).toContain('model_int8.onnx_data');
    expect(html).toContain('29 MB');
    expect(html).toContain('https://huggingface.co/QuantumNous/astrlink-guard');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer"');
    expect(html).toContain('检测并安装');
    expect(html).not.toContain('模型镜像');
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
  });

  it('renders automatic download byte progress with accessible semantics', () => {
    const html = renderGuard(
      {
        ...GUARD_STATUS,
        state: 'downloading',
        installed: false,
        settings: { ...GUARD_STATUS.settings, enabled: false },
        receivedBytes: 25,
        totalBytes: 100,
      },
      { installation: GUARD_INSTALLATION },
    );

    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="25"');
    expect(html).toContain('模型下载进度');
    expect(buttonLabels(html)).not.toContain('删除模型');
    expect(html).not.toContain('检测并安装');
    expect(html).toContain('自动回退到正则脱敏');
  });

  it('unlocks Guard switch, hides local install panel, and renders remote probe status when external URL is used', () => {
    const html = renderGuard(
      {
        ...GUARD_STATUS,
        state: 'ready',
        installed: false,
        settings: {
          ...GUARD_STATUS.settings,
          enabled: true,
          remoteUrl: 'http://100.89.187.0:18081',
        },
      },
      {
        installation: GUARD_INSTALLATION,
        probeResult: {
          available: true,
          url: 'http://100.89.187.0:18081',
          latencyMs: 14,
          model: 'QuantumNous/astrlink-guard',
          variant: 'int8',
        },
      },
    );

    expect(html).toContain('外部模型');
    expect(html).toContain('http://100.89.187.0:18081');
    expect(html).toContain('服务可用 · QuantumNous/astrlink-guard (int8) · 14 ms');
    expect(switchTags(html)[0]).not.toContain('data-disabled=""');
    expect(html).toContain('测试识别');
    expect(html).not.toContain('自动下载');
    expect(html).not.toContain('空闲卸载');
  });

  it('distinguishes stopped, standby, loading and ready lifecycle states', () => {
    const stopped = renderGuard({
      ...GUARD_STATUS,
      state: 'installed',
      settings: { ...GUARD_STATUS.settings, enabled: false },
    });
    expect(stopped).toContain('已停止');
    expect(buttonLabels(stopped)).toContain('删除模型');
    expect(buttonLabels(stopped)).not.toContain('测试识别');

    const standby = renderGuard({ ...GUARD_STATUS, state: 'installed' });
    expect(standby).toContain('待命（自动唤醒）');
    expect(buttonLabels(standby)).toContain('测试识别');

    const loading = renderGuard({ ...GUARD_STATUS, state: 'loading' });
    expect(loading).toContain('加载中');

    const ready = renderGuard(GUARD_STATUS);
    expect(ready).toContain('运行中');

    expect(guardDisplayState({ ...GUARD_STATUS, state: 'installed' })).toBe('standby');
    expect(
      guardDisplayState({
        ...GUARD_STATUS,
        state: 'installed',
        settings: { ...GUARD_STATUS.settings, enabled: false },
      }),
    ).toBe('stopped');
    expect(guardDisplayState({ ...GUARD_STATUS, state: 'missing', installed: false })).toBe(
      'missing',
    );
  });

  it('keeps threshold percent, idle minutes and residency under collapsed advanced settings', () => {
    const html = renderGuard(GUARD_STATUS);

    expect(html).toContain('高级设置');
    expect(html).toContain('置信度阈值（%）');
    expect(html).toContain('空闲卸载（分钟）');
    expect(html).toContain('常驻内存');
    expect(html).toContain('value="80"');
    expect(html).toContain('value="5"');
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
    expect(html).not.toMatch(/<select[\s>]/i);
    expect(html).not.toMatch(/<input[^>]+type="number"/i);

    expect(
      guardSettingsFromDraft(
        { threshold: '80', idleMinutes: '5', resident: true, remoteUrl: '' },
        true,
      ),
    ).toEqual({
      ok: true,
      settings: { enabled: true, threshold: 0.8, idleMs: null },
    });
    expect(
      guardSettingsFromDraft(
        { threshold: '92.5', idleMinutes: '30', resident: false, remoteUrl: '' },
        false,
      ),
    ).toEqual({
      ok: true,
      settings: { enabled: false, threshold: 0.925, idleMs: 1_800_000 },
    });
  });

  it('keeps skipped model labels when saving other advanced settings', () => {
    const draft = guardDraftFromSettings({
      ...GUARD_STATUS.settings,
      skipLabels: ['url', 'ip_address'],
    });
    expect(guardSettingsFromDraft({ ...draft, threshold: '70' }, true)).toMatchObject({
      ok: true,
      settings: { threshold: 0.7, skipLabels: ['url', 'ip_address'] },
    });
  });

  it('rejects threshold and idle values outside the shared contract', () => {
    expect(guardSettingsFromDraft({ ...EMPTY_GUARD_DRAFT, threshold: '101' }, true)).toEqual({
      ok: false,
      error: 'threshold',
    });
    expect(guardSettingsFromDraft({ ...EMPTY_GUARD_DRAFT, threshold: '' }, true)).toEqual({
      ok: false,
      error: 'threshold',
    });
    expect(guardSettingsFromDraft({ ...EMPTY_GUARD_DRAFT, threshold: 'abc' }, true)).toEqual({
      ok: false,
      error: 'threshold',
    });
    expect(guardSettingsFromDraft({ ...EMPTY_GUARD_DRAFT, idleMinutes: '0' }, true)).toEqual({
      ok: false,
      error: 'idle',
    });
    expect(guardSettingsFromDraft({ ...EMPTY_GUARD_DRAFT, idleMinutes: '1441' }, true)).toEqual({
      ok: false,
      error: 'idle',
    });
    expect(
      guardSettingsFromDraft({ ...EMPTY_GUARD_DRAFT, idleMinutes: '1.5' }, true),
    ).toMatchObject({ ok: true, settings: { idleMs: 90_000 } });
    expect(guardSettingsFromDraft({ ...EMPTY_GUARD_DRAFT, idleMinutes: '0.0001' }, true)).toEqual({
      ok: false,
      error: 'idle',
    });
    expect(guardSettingsFromDraft({ ...EMPTY_GUARD_DRAFT, idleMinutes: 'abc' }, true)).toEqual({
      ok: false,
      error: 'idle',
    });
    expect(
      guardSettingsFromDraft({ ...EMPTY_GUARD_DRAFT, idleMinutes: '1440' }, false),
    ).toMatchObject({ ok: true, settings: { idleMs: 86_400_000, enabled: false } });
    expect(
      guardSettingsFromDraft(
        { ...EMPTY_GUARD_DRAFT, idleMinutes: 'nonsense', resident: true },
        true,
      ),
    ).toMatchObject({ ok: true, settings: { idleMs: null, enabled: true } });
  });

  it('round-trips persisted settings into editable percent and minutes', () => {
    expect(guardDraftFromSettings({ enabled: true, threshold: 0.8, idleMs: 300_000 })).toEqual({
      threshold: '80',
      idleMinutes: '5',
      resident: false,
      remoteUrl: '',
    });
    expect(guardDraftFromSettings({ enabled: false, threshold: 0.805, idleMs: null })).toEqual({
      threshold: '80.5',
      idleMinutes: '5',
      resident: true,
      remoteUrl: '',
    });
    const subMinute = guardDraftFromSettings({
      enabled: true,
      threshold: 0.8,
      idleMs: 1000,
    });
    expect(subMinute.idleMinutes).toBe('0.01667');
    expect(guardSettingsFromDraft(subMinute, true)).toMatchObject({
      ok: true,
      settings: { idleMs: 1000 },
    });
  });

  it('surfaces load and inference failures with a retry while staying on regex fallback', () => {
    const html = renderGuard({ ...GUARD_STATUS, state: 'error', error: 'load' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('模型加载失败，已回退到正则脱敏。');
    expect(buttonLabels(html)).toContain('重试');
    expect(html).toContain('自动回退到正则脱敏');

    const inference = renderGuard({ ...GUARD_STATUS, state: 'error', error: 'inference' });
    expect(inference).toContain('最近一次推理失败，已回退到正则脱敏。');
    expect(buttonLabels(inference)).toContain('重试');

    const verification = renderGuard({
      ...GUARD_STATUS,
      state: 'error',
      error: 'verification',
      installed: false,
      settings: { ...GUARD_STATUS.settings, enabled: false },
    });
    expect(buttonLabels(verification)).not.toContain('重试');
    expect(buttonLabels(verification)).toContain('自动下载');
    expect(buttonLabels(verification)).toContain('检测并安装');

    const verificationWithWeights = renderGuard({
      ...GUARD_STATUS,
      state: 'error',
      error: 'verification',
    });
    expect(buttonLabels(verificationWithWeights)).not.toContain('重试');
    expect(buttonLabels(verificationWithWeights)).toContain('自动下载');
    expect(buttonLabels(verificationWithWeights)).toContain('检测并安装');

    const download = renderGuard({
      ...GUARD_STATUS,
      state: 'error',
      error: 'download',
      installed: false,
      settings: { ...GUARD_STATUS.settings, enabled: false },
    });
    expect(buttonLabels(download)).not.toContain('重试');
    expect(buttonLabels(download)).toContain('自动下载');

    const disabledLoad = renderGuard({
      ...GUARD_STATUS,
      state: 'error',
      error: 'load',
      settings: { ...GUARD_STATUS.settings, enabled: false },
    });
    expect(buttonLabels(disabledLoad)).not.toContain('重试');

    expect(guardRetryAvailable({ ...GUARD_STATUS, state: 'error', error: 'load' })).toBe(true);
    expect(guardRetryAvailable({ ...GUARD_STATUS, state: 'error', error: 'inference' })).toBe(true);
    expect(
      guardRetryAvailable({ ...GUARD_STATUS, state: 'error', error: 'load', installed: false }),
    ).toBe(false);
    expect(
      guardRetryAvailable({
        ...GUARD_STATUS,
        state: 'error',
        error: 'load',
        settings: { ...GUARD_STATUS.settings, enabled: false },
      }),
    ).toBe(false);
    expect(
      guardRetryAvailable({
        ...GUARD_STATUS,
        state: 'error',
        error: 'verification',
        installed: false,
      }),
    ).toBe(false);
    expect(
      guardRetryAvailable({ ...GUARD_STATUS, state: 'error', error: 'download', installed: false }),
    ).toBe(false);
    expect(guardRetryAvailable({ ...GUARD_STATUS, state: 'error', error: 'delete' })).toBe(false);
    expect(guardRetryAvailable({ ...GUARD_STATUS, state: 'ready', error: null })).toBe(false);
  });

  it('reports retry outcomes without unreachable install or download messages', () => {
    expect(guardRetryToastKey({ ...GUARD_STATUS, error: null })).toBe(
      'hub.redaction.guard.retryStartedToast',
    );
    expect(guardRetryToastKey({ ...GUARD_STATUS, error: 'load' })).toBe(
      'hub.redaction.guard.error.load',
    );
    expect(guardRetryToastKey({ ...GUARD_STATUS, error: 'inference' })).toBe(
      'hub.redaction.guard.error.inference',
    );
    expect(guardRetryToastKey({ ...GUARD_STATUS, error: null })).not.toBe(
      'hub.redaction.guard.installedToast',
    );
    expect(guardRetryToastKey({ ...GUARD_STATUS, error: null })).not.toBe(
      'hub.redaction.guard.downloadStartedToast',
    );
  });

  it('reports a failed weight deletion precisely and keeps a retry', () => {
    const html = renderGuard({
      ...GUARD_STATUS,
      state: 'error',
      error: 'delete',
      installed: false,
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain('删除模型权重失败，文件可能仍占用磁盘，请重试。');
    expect(buttonLabels(html)).toContain('重试删除');
    expect(html).not.toContain('模型权重已删除');
  });

  it('shows local masked test results without AI when detection is enabled', () => {
    const html = renderTestPanel({ result: GUARD_TEST_RESULT });

    expect(html).toContain('测试识别');
    expect(html).toContain('关闭');
    expect(html).toContain('测试文本仅在本机处理，不会发送给 AI 服务。');
    expect(html).toContain(`最多 ${GUARD_TEST_LIMIT} 个字符`);
    expect(html).toContain('脱敏结果');
    expect(html).toContain('命中 2 处');
    expect(html).toContain('{{NAME_abc123}}');
    expect(html).toContain('{{PHONE_def456}}');
    expect(html).toContain('姓名');
    expect(html).toContain('手机号');
  });

  it('clears local test output on edit and ignores stale responses', () => {
    const submitted = guardTestReducer(
      { ...INITIAL_GUARD_TEST_STATE, value: '原文' },
      { type: 'success', text: '原文', result: GUARD_TEST_RESULT },
    );
    expect(submitted).toMatchObject({ result: GUARD_TEST_RESULT, error: null, busy: false });

    const edited = guardTestReducer(submitted, { type: 'edit', value: '新文本' });
    expect(edited).toEqual({ value: '新文本', busy: false, result: null, error: null });

    const staleSuccess = guardTestReducer(submitted, {
      type: 'success',
      text: '旧文本',
      result: GUARD_TEST_RESULT,
    });
    expect(staleSuccess).toBe(submitted);

    const failed = guardTestReducer(
      { ...INITIAL_GUARD_TEST_STATE, value: '文本', busy: true },
      { type: 'failure', text: '文本', error: '失败' },
    );
    expect(failed).toMatchObject({ busy: false, error: '失败' });

    const staleFailure = guardTestReducer(
      { ...INITIAL_GUARD_TEST_STATE, value: '新文本' },
      { type: 'failure', text: '旧文本', error: '失败' },
    );
    expect(staleFailure.error).toBeNull();
  });

  it('unmounts local test output when the panel is closed', () => {
    const panel = (
      <GuardTestPanelView
        value="残留文本"
        busy={false}
        result={GUARD_TEST_RESULT}
        error={null}
        onChange={() => {}}
        onRun={() => {}}
        onClose={() => {}}
      />
    );
    const closed = renderGuard(GUARD_STATUS, { testOpen: false, testPanel: panel });
    expect(closed).not.toContain('测试文本');
    expect(closed).not.toContain('{{NAME_abc123}}');

    const open = renderGuard(GUARD_STATUS, { testOpen: true, testPanel: panel });
    expect(open).toContain('测试文本');
    expect(open).toContain('{{NAME_abc123}}');
  });

  it('does not expose local testing while detection is disabled', () => {
    const html = renderGuard(
      {
        ...GUARD_STATUS,
        state: 'installed',
        settings: { ...GUARD_STATUS.settings, enabled: false },
      },
      {
        testOpen: true,
        testPanel: (
          <GuardTestPanelView
            value=""
            busy={false}
            result={GUARD_TEST_RESULT}
            error={null}
            onChange={() => {}}
            onRun={() => {}}
            onClose={() => {}}
          />
        ),
      },
    );

    expect(html).not.toContain('测试文本');
    expect(html).not.toContain('{{NAME_abc123}}');
    expect(buttonLabels(html)).not.toContain('测试识别');
  });

  it('keeps automatic download and manual detection on independent actions', () => {
    const downloading = actionButtons(renderInstallation('download'));
    expect(downloading.find((button) => button.label === '自动下载')).toMatchObject({ busy: true });
    expect(downloading.find((button) => button.label === '检测并安装')).toMatchObject({
      busy: false,
    });

    const installing = actionButtons(renderInstallation('install'));
    expect(installing.find((button) => button.label === '自动下载')).toMatchObject({
      busy: false,
    });
    expect(installing.find((button) => button.label === '检测并安装')).toMatchObject({
      busy: true,
    });

    const busyCard = actionButtons(
      renderGuard(
        {
          ...GUARD_STATUS,
          state: 'missing',
          installed: false,
          settings: { ...GUARD_STATUS.settings, enabled: false },
        },
        { installation: GUARD_INSTALLATION, busy: 'download' },
      ),
    );
    expect(busyCard.find((button) => button.label === '刷新')).toMatchObject({ disabled: true });
  });

  it('polls quickly during download/load and keeps a heartbeat only for enabled installations', () => {
    expect(guardPollInterval({ ...GUARD_STATUS, state: 'downloading', installed: false })).toBe(
      GUARD_FAST_POLL_MS,
    );
    expect(guardPollInterval({ ...GUARD_STATUS, state: 'loading' })).toBe(GUARD_FAST_POLL_MS);
    expect(guardPollInterval({ ...GUARD_STATUS, state: 'installed' })).toBe(GUARD_IDLE_POLL_MS);
    expect(guardPollInterval({ ...GUARD_STATUS, state: 'ready' })).toBe(GUARD_IDLE_POLL_MS);
    expect(guardPollInterval({ ...GUARD_STATUS, state: 'error', error: 'inference' })).toBe(
      GUARD_IDLE_POLL_MS,
    );
    expect(
      guardPollInterval({
        ...GUARD_STATUS,
        state: 'installed',
        settings: { ...GUARD_STATUS.settings, enabled: false },
      }),
    ).toBeNull();
    expect(guardPollInterval({ ...GUARD_STATUS, state: 'missing', installed: false })).toBeNull();
    expect(guardPollInterval(null)).toBeNull();
  });

  it('localizes installation, lifecycle and test copy in English', () => {
    const missing = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="light">
        <GuardCardView
          status={{
            ...GUARD_STATUS,
            state: 'missing',
            installed: false,
            settings: { ...GUARD_STATUS.settings, enabled: false },
          }}
          draft={guardDraftFromSettings({
            ...GUARD_STATUS.settings,
            enabled: false,
          })}
          installation={GUARD_INSTALLATION}
          installationError={null}
          busy={null}
          refreshing={false}
          loadError={null}
          draftError={null}
          deleting={false}
          testOpen={false}
          testPanel={null}
          handlers={handlers()}
        />
      </MgUiProvider>,
    );
    expect(missing).toContain('AstrLink Guard Local Detector');
    expect(missing).toContain('Not installed');
    expect(missing).toContain('Download automatically');
    expect(missing).toContain('Manual installation');
    expect(missing).toContain('Server directory');
    expect(missing).toContain('Copy directory');
    expect(missing).toContain('Verify &amp; install');
    expect(missing).not.toMatch(/mirror/i);

    const ready = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="light">
        <GuardCardView
          status={GUARD_STATUS}
          draft={guardDraftFromSettings(GUARD_STATUS.settings)}
          installation={null}
          installationError={null}
          busy={null}
          refreshing={false}
          loadError={null}
          draftError={null}
          deleting={false}
          testOpen={false}
          testPanel={null}
          handlers={handlers()}
        />
      </MgUiProvider>,
    );
    expect(ready).toContain('Ready');
    expect(ready).toContain('Confidence threshold (%)');
    expect(ready).toContain('Idle unload (minutes)');
    expect(ready).toContain('Keep model resident');
    expect(ready).not.toMatch(/<select[\s>]/i);

    const testPanel = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="light">
        <GuardTestPanelView
          value=""
          busy={false}
          result={GUARD_TEST_RESULT}
          error={null}
          onChange={() => {}}
          onRun={() => {}}
          onClose={() => {}}
        />
      </MgUiProvider>,
    );
    expect(testPanel).toContain('Test detection');
    expect(testPanel).toContain('Protected text');
    expect(testPanel).toContain('2 matches');
    expect(testPanel).toContain('processed locally');
  });

  it('labels Guard-detected placeholder types instead of leaking i18n keys', () => {
    const named: DryRunResult = {
      ...SAMPLE_RESULT,
      stages: {
        ...SAMPLE_RESULT.stages,
        redaction: {
          ...SAMPLE_RESULT.stages.redaction,
          reports: [
            {
              field: 'content',
              spans: [
                {
                  start: 0,
                  end: 2,
                  type: 'NAME',
                  placeholder: '{{NAME_abc123}}',
                  ruleId: 'astrlink-guard:name',
                  ruleKey: 'astrlink-guard-name',
                },
              ],
            },
          ],
          totalHits: 1,
        },
      },
    };
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <StageTimeline result={named} />
      </MgUiProvider>,
    );
    expect(html).toContain('姓名');
    expect(html).not.toContain('hub.redaction.placeholder.NAME');
  });

  it('formats download bytes and percentages', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(40_894_464)).toBe('39 MB');
    expect(downloadPercent(25, 100)).toBe(25);
    expect(downloadPercent(0, 0)).toBeNull();
  });

  it('formats safe audit sender and source metadata', () => {
    expect(auditSenderLabel({ senderName: 'Bank Alert', senderAddress: '{{EMAIL_abc123}}' })).toBe(
      'Bank Alert <{{EMAIL_abc123}}>',
    );
    expect(auditSenderLabel({ senderName: 'Bank Alert', senderAddress: null })).toBe('Bank Alert');
    expect(auditSenderLabel({ senderName: null, senderAddress: '{{EMAIL_abc123}}' })).toBe(
      '{{EMAIL_abc123}}',
    );
    expect(auditSenderLabel({ senderName: null, senderAddress: null })).toBe('');
    expect(
      auditRecipientLabel({ recipientName: 'Ops', recipientAddress: '{{EMAIL_abc123}}' }),
    ).toBe('Ops <{{EMAIL_abc123}}>');
    expect(auditRecipientLabel({ recipientName: null, recipientAddress: null })).toBe('');
    expect(
      auditSourceDetail({
        sourceMailbox: 'Work Mail',
        sourceMailboxAddress: '{{EMAIL_abc123}}',
        sourceFolder: 'INBOX',
      }),
    ).toBe('Work Mail · {{EMAIL_abc123}} · INBOX');
    expect(auditSourceDetail({ sourceMailbox: 'Work Mail', sourceFolder: 'INBOX' })).toBe(
      'Work Mail · INBOX',
    );
    expect(auditSourceDetail({ sourceMailbox: 'Work Mail', sourceFolder: null })).toBe('Work Mail');
    expect(auditSourceDetail({ sourceMailbox: null, sourceFolder: null })).toBe('');
  });
});
