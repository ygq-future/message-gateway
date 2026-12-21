import { describe, expect, it } from 'bun:test';
import { createTranslator, MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AiFailureItem, AuditListItem, DryRunResult, MailDedupMatch } from '../src/api';
import { App } from '../src/App';
import { AuditDedupSummary, AuditEnvelopeSection } from '../src/features/audit/AuditEnvelope';
import {
  AiFailureHistoryList,
  type AiFailureHistoryViewProps,
} from '../src/features/ai/ai-failure-history-list';
import { StageTimeline } from '../src/pages/DryRunTimeline';
import { AiPage } from '../src/pages/AiPage';
import { AuditMessageCell } from '../src/features/chat/MessageDeliveryList';
import { AuditsPage } from '../src/pages/AuditsPage';
import { DryRunPage } from '../src/pages/DryRunPage';
import { RedactionPage } from '../src/pages/RedactionPage';
import { RoutingPage } from '../src/pages/RoutingPage';
import { SettingsPage } from '../src/pages/SettingsPage';
import { downloadPercent, formatBytes } from '../src/features/guard/guard-model';
import { RecentMessageRow, RecentMessagesSection, SourcesPage } from '../src/pages/SourcesPage';
import {
  RedactionHistoryList,
  type RedactionHistoryViewProps,
} from '../src/features/redaction/redaction-history-list';
import type { RedactionMappingItem } from '../src/api';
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
} from '../src/shared/presentation';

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
