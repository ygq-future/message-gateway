import type {
  AuditListItem,
  OutboxEntry,
  DeliveryJob,
  MessageDeliveryGroup,
  PushErrorDiagnostic,
} from '@mg/shared/contracts';
import {
  normalizeHttpProxyUrl,
  proxyModeOf as providerProxyModeOf,
  redactProxyCredentials as redactProxyUrlCredentials,
} from '@mg/shared/proxy';
import {
  api,
  buildProviderProxyPayload,
  deliveryChannelNames,
  formatDeliveryChannelOption,
} from '../src/api';
import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageHistory } from '../src/features/chat/MessageHistory';
import { DiagnosticBanner } from '../src/features/chat/DiagnosticBanner';
import { MessageDeliveryList, MessageResultBadge } from '../src/features/chat/MessageDeliveryList';
import { AuditsPage } from '../src/pages/AuditsPage';

const SAMPLE_DIAGNOSTIC: PushErrorDiagnostic = {
  code: 'QQ_API_304036',
  providerType: 'qq_official',
  retryable: false,
  httpStatus: 400,
  providerCode: 304036,
  rawMessage: 'markdown permission denied',
  titleZh: 'QQ Bot 未开通原生 Markdown 权限或格式受限',
  titleEn: 'QQ Bot lacks native Markdown permission or syntax rejected',
  hintZh: '请切换纯文本格式发送或检查开放平台 Markdown 权限。',
  hintEn: 'Switch format to Plain Text or verify Markdown permissions.',
  category: 'format',
};

const noop = () => {};

function makeAudit(overrides: Partial<AuditListItem> = {}): AuditListItem {
  return {
    id: 'audit-1',
    eventId: 'evt-1',
    sourceKey: 'mail-inbox',
    sourceType: 'email',
    origin: 'internal',
    status: 'dispatched',
    aiStatus: 'ok',
    occurredAt: '2026-12-19T07:00:00.000Z',
    receivedAt: '2026-12-19T07:00:01.000Z',
    createdAt: Date.UTC(2026, 11, 19, 7, 0, 1),
    hasRawPayload: true,
    subject: 'Message subject',
    senderName: 'Alice',
    senderAddress: 'alice@example.com',
    recipientName: 'Bob',
    recipientAddress: 'bob@example.com',
    sourceMailbox: 'Collecting Mailbox',
    sourceMailboxAddress: 'collect@example.com',
    sourceFolder: 'INBOX',
    ...overrides,
  };
}

function makeMail(overrides: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    id: 'mail-1',
    eventId: 'evt-mail',
    idempotencyKey: 'idem-1',
    sourceKey: 'mail-inbox',
    status: 'failed',
    attemptCount: 2,
    maxAttemptCount: 3,
    nextAttemptAt: Date.UTC(2026, 11, 19, 8, 0, 0),
    lastError: 'smtp boom',
    lastStatusCode: 550,
    createdAt: '2026-12-19T07:00:00.000Z',
    updatedAt: '2026-12-19T07:05:00.000Z',
    deliveredAt: null,
    hubStatus: 'failed',
    hubStatusReason: null,
    hubUpdatedAt: null,
    hubAttempt: 1,
    retryable: true,
    retryMode: 'replay',
    pendingPhase: null,
    purgeable: true,
    title: 'Mail subject',
    senderAddress: 'sender@example.com',
    occurredAt: '2026-12-19T07:00:00.000Z',
    ...overrides,
  };
}

function makeJob(overrides: Partial<DeliveryJob> = {}): DeliveryJob {
  return {
    id: 'job-1',
    dispatchId: 'dispatch-1',
    eventId: 'evt-webhook',
    requestId: null,
    channelAliasId: 'alias-1',
    channelAlias: 'dest-tg-abc',
    bindingId: 'binding-1',
    providerAccountId: 'provider-1',
    providerType: 'telegram',
    targetType: 'chat',
    targetId: '12345',
    title: 'Webhook event title',
    content: 'payload',
    format: 'text',
    urgency: 'normal',
    metadataJson: '{}',
    status: 'dead_letter',
    attemptCount: 1,
    maxAttempts: 3,
    nextAttemptAt: Date.UTC(2026, 11, 19, 8, 0, 0),
    lastError: 'telegram rejected',
    lastErrorCode: null,
    providerMessageId: null,
    usedFallbackFormat: false,
    chunkCount: 1,
    quotaWarning: false,
    createdAt: '2026-12-19T07:00:00.000Z',
    updatedAt: '2026-12-19T07:05:00.000Z',
    deliveredAt: null,
    ...overrides,
  };
}

function makeGroup(
  overrides: Partial<MessageDeliveryGroup> & { key: string },
): MessageDeliveryGroup {
  return {
    eventId: overrides.eventId ?? `evt-${overrides.key}`,
    mail: null,
    deliveries: [],
    audit: null,
    receivedAt: '2026-12-19T07:00:01.000Z',
    sourceKey: 'mail-inbox',
    jobStatus: null,
    result: 'delivered',
    bucket: 'delivered',
    duplicates: [],
    ...overrides,
  };
}

function renderZh(node: ReactNode) {
  return renderToStaticMarkup(
    <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
      {node}
    </MgUiProvider>,
  );
}

describe('Chat Gateway Slice 04 Web UI contracts', () => {
  it('names direct and grouped deliveries while keeping deleted destinations identifiable', () => {
    const group = { id: 'group', alias: 'grp-team-123', displayName: '值班群' };
    const name = deliveryChannelNames([
      group,
      { id: 'single', alias: 'dest-tg-abc', displayName: '家庭通知' },
      { id: 'empty', alias: 'dest-blank', displayName: '  ' },
    ]);
    expect(name({ channelAliasId: 'single', channelAlias: 'dest-tg-abc' })).toBe('家庭通知');
    expect(name({ channelAliasId: 'group', channelAlias: 'grp-team-123' })).toBe('值班群');
    expect(name({ channelAliasId: '', channelAlias: 'grp-team-123' })).toBe('值班群');
    expect(name({ channelAliasId: 'deleted', channelAlias: 'grp-team-123' })).toBe('grp-team-123');
    expect(name({ channelAliasId: 'empty', channelAlias: 'dest-blank' })).toBe('dest-blank');
    expect(formatDeliveryChannelOption(group)).toBe('值班群 (grp-team-123)');
  });

  it('renders bilingual DiagnosticBanner with alert role and actionable zh-CN / en-US copy', () => {
    const zhHtml = renderZh(<DiagnosticBanner diagnostic={SAMPLE_DIAGNOSTIC} />);
    expect(zhHtml).toContain('role="alert"');
    expect(zhHtml).toContain('QQ_API_304036');
    expect(zhHtml).toContain('QQ Bot 未开通原生 Markdown 权限或格式受限');
    expect(zhHtml).toContain('请切换纯文本格式发送');

    const enHtml = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="dark">
        <DiagnosticBanner diagnostic={SAMPLE_DIAGNOSTIC} />
      </MgUiProvider>,
    );
    expect(enHtml).toContain('QQ Bot lacks native Markdown permission or syntax rejected');
    expect(enHtml).toContain('Switch format to Plain Text');
  });

  it('serializes every optional unified message delivery filter on the hub route', async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ input, init });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            items: [],
            total: 0,
            limit: 20,
            offset: 40,
            summary: { all: 5, delivered: 2, skipped: 1, processing: 1, error: 1 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    }) as typeof fetch;
    try {
      const response = await api.chat.listMessageDeliveries({
        limit: 20,
        offset: 40,
        status: 'dead_letter',
        channelAlias: 'dest-tg-abc',
        mailStatus: 'failed',
        sourceKey: 'mail-inbox',
        aiStatus: 'timeout',
        auditStatus: 'dispatch_failed',
        from: 1_700_000_000_000,
        to: 1_700_000_100_000,
        q: 'otp',
        bucket: 'error',
        outcome: 'failed',
      });
      expect(response.summary).toEqual({
        all: 5,
        delivered: 2,
        skipped: 1,
        processing: 1,
        error: 1,
      });
      const input = calls[0]?.input;
      if (typeof input !== 'string') throw new Error('expected string request URL');
      const url = new URL(input, 'http://localhost');
      expect(url.pathname).toBe('/api/message-deliveries');
      expect(url.searchParams.get('limit')).toBe('20');
      expect(url.searchParams.get('offset')).toBe('40');
      expect(url.searchParams.get('status')).toBe('dead_letter');
      expect(url.searchParams.get('channelAlias')).toBe('dest-tg-abc');
      expect(url.searchParams.get('mailStatus')).toBe('failed');
      expect(url.searchParams.get('sourceKey')).toBe('mail-inbox');
      expect(url.searchParams.get('aiStatus')).toBe('timeout');
      expect(url.searchParams.get('auditStatus')).toBe('dispatch_failed');
      expect(url.searchParams.get('from')).toBe('1700000000000');
      expect(url.searchParams.get('to')).toBe('1700000100000');
      expect(url.searchParams.get('q')).toBe('otp');
      expect(url.searchParams.get('bucket')).toBe('error');
      expect(url.searchParams.get('outcome')).toBe('failed');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('renders search, counted quick filters and only message history plus mail sync tabs', () => {
    const consoleHtml = renderZh(<MessageHistory />);
    for (const text of [
      '搜索标题、发件人、事件或来源',
      '全部',
      '已送达',
      '未通知',
      '处理中',
      '异常',
      '更多筛选',
      '批量操作',
    ]) {
      expect(consoleHtml).toContain(text);
    }
    expect(consoleHtml).not.toContain('投递与死信');
    expect(consoleHtml).not.toContain('全部处理状态');
    expect(consoleHtml).not.toContain('选择邮件');

    const auditsHtml = renderZh(<AuditsPage onImportAudit={noop} />);
    expect(auditsHtml).toContain('消息记录');
    expect(auditsHtml).toContain('邮箱同步');
    expect(auditsHtml).not.toContain('投递与死信');
    expect(auditsHtml).not.toContain('审计日志');
  });

  it('renders compact rows with recipient column, one result badge and abnormal AI hints only', () => {
    const html = renderZh(
      <MessageDeliveryList
        items={[
          makeGroup({
            key: 'evt-main',
            sourceKey: 'mail-inbox',
            audit: makeAudit({
              id: 'audit-main',
              eventId: 'evt-main',
              subject: 'OTP code',
              senderName: 'Alice',
              senderAddress: 'alice@example.com',
              aiStatus: 'timeout',
              deliveryOutcome: {
                outcome: 'partial_delivered',
                deliveredCount: 1,
                failedCount: 1,
                retryingCount: 0,
                pendingCount: 0,
                totalTargets: 2,
              },
            }),
            deliveries: [makeJob({ id: 'job-failed', eventId: 'evt-main' })],
            result: 'partial',
            bucket: 'error',
          }),
          makeGroup({
            key: 'evt-ok',
            sourceKey: 'webhook-src',
            audit: makeAudit({
              id: 'audit-ok',
              eventId: 'evt-ok',
              sourceKey: 'webhook-src',
              subject: 'Newsletter',
              senderName: 'News',
              senderAddress: 'news@example.com',
              aiStatus: 'ok',
            }),
            result: 'delivered',
            bucket: 'delivered',
          }),
          makeGroup({
            key: 'evt-mail',
            sourceKey: 'mail-collector',
            mail: makeMail({ id: 'mail-only', title: 'Mail only', senderAddress: 'x@y' }),
            result: 'mail_failed',
            bucket: 'error',
          }),
          makeGroup({
            key: 'evt-processing',
            sourceKey: 'processing-source',
            result: 'processing',
            bucket: 'processing',
          }),
        ]}
        loading={false}
        expandedKeys={new Set()}
        batchMode={false}
        selectedMailIds={new Set()}
        selectedTargetIds={new Set()}
        busyGroupKey={null}
        busyTargetId={null}
        channelName={(job) => job.channelAlias}
        onToggleExpand={noop}
        onToggleMail={noop}
        onToggleTarget={noop}
        onOpenDetail={noop}
        onRetryGroup={noop}
        onRedriveTarget={noop}
      />,
    );
    expect(html).toContain('OTP code');
    const cards = html.match(/<article\b[^>]*>[\s\S]*?<\/article>/g) ?? [];
    expect(cards).toHaveLength(4);
    expect(cards[0]).toContain('aria-label="详情: OTP code"');
    expect(cards[0]).toContain('重试');
    expect(cards[1]).toContain('aria-label="详情: Newsletter"');
    expect(cards[1]).toContain('md:hidden');
    expect(cards[1]).toContain('hidden md:order-4 md:flex');
    expect(html).toContain('Alice &lt;alice@example.com&gt;');
    expect(html).toContain('Newsletter');
    expect(html).toContain('Mail only');
    expect(html).toContain('部分送达');
    expect(html).toContain('1/2');
    expect(html).toContain('已送达');
    expect(html).toContain('邮件失败');
    expect(html).toContain('处理中');
    expect(html).toContain('超时');
    expect(html).toContain('收件人');
    expect(html).toContain('bob@example.com');
    expect(html).not.toContain('INBOX');
    expect(html).not.toContain('mail-inbox');
    expect(html).not.toContain('未知发件人');
    expect(html).not.toContain('正常');
    expect(html).not.toContain('选择邮件');
    expect(html).not.toContain('选择目标');
    // Without expandable rows, omit the leading expand column so the time column starts flush.
    expect(html).toContain('md:grid-cols-[8.5rem_minmax(0,1fr)_12rem_7.25rem_10rem]');
    expect(html).not.toContain('md:grid-cols-[2.25rem_8.5rem_minmax(0,1fr)_12rem_7.25rem_10rem]');
    expect(html).not.toContain('>展开<');

    const webhookHtml = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <MessageDeliveryList
          items={[
            makeGroup({
              key: 'evt-hook',
              sourceKey: 'test-f877df95',
              sourceName: 'Beszel',
              audit: makeAudit({
                id: 'audit-hook',
                eventId: 'evt-hook',
                origin: 'hook',
                sourceType: 'webhook',
                sourceKey: 'test-f877df95',
                sourceName: 'Beszel',
                subject: 'Test Alert',
                senderName: null,
                senderAddress: null,
                recipientName: null,
                recipientAddress: null,
                sourceMailbox: null,
                sourceMailboxAddress: null,
                sourceFolder: null,
              }),
              result: 'delivered',
              bucket: 'delivered',
            }),
          ]}
          loading={false}
          expandedKeys={new Set()}
          batchMode={false}
          selectedMailIds={new Set()}
          selectedTargetIds={new Set()}
          channelName={(job) => job.channelAlias}
          onToggleExpand={noop}
          onToggleMail={noop}
          onToggleTarget={noop}
          onOpenDetail={noop}
          onRetryGroup={noop}
          onRedriveTarget={noop}
        />
      </MgUiProvider>,
    );
    expect(webhookHtml).toContain('来源 / 收件人');
    expect(webhookHtml).toContain('>Beszel</span>');
    expect(webhookHtml).toContain('title="Beszel (test-f877df95)"');
  });

  it('expands linked duplicates and limits failed-target selection to batch mode', () => {
    const child = makeGroup({
      key: 'evt-dup',
      audit: makeAudit({
        id: 'audit-dup',
        eventId: 'evt-dup',
        subject: 'Duplicate subject',
        senderName: 'Dup Sender',
        senderAddress: 'dup@example.com',
        status: 'deduplicated',
      }),
      result: 'deduplicated',
      bucket: 'skipped',
    });
    const group = makeGroup({
      key: 'evt-main',
      audit: makeAudit({ id: 'audit-main', eventId: 'evt-main', subject: 'Main subject' }),
      mail: makeMail({ id: 'mail-main' }),
      deliveries: [
        makeJob({ id: 'job-dead', targetId: 'failed-target', status: 'dead_letter' }),
        makeJob({ id: 'job-ok', targetId: 'ok-target', status: 'delivered' }),
      ],
      duplicates: [child],
      result: 'dead_letter',
      bucket: 'error',
    });
    const baseProps = {
      items: [group],
      loading: false,
      selectedMailIds: new Set<string>(),
      selectedTargetIds: new Set<string>(),
      busyGroupKey: null,
      busyTargetId: null,
      channelName: (job: DeliveryJob) => job.channelAlias,
      onToggleExpand: noop,
      onToggleMail: noop,
      onToggleTarget: noop,
      onOpenDetail: noop,
      onRetryGroup: noop,
      onRedriveTarget: noop,
    };

    const batchHtml = renderZh(
      <MessageDeliveryList {...baseProps} batchMode expandedKeys={new Set(['evt-main'])} />,
    );
    expect(batchHtml).toContain('关联重复 (1)');
    expect(batchHtml).toContain('Duplicate subject');
    expect(batchHtml).toContain('失败目标 (1)');
    expect(batchHtml).toContain('failed-target');
    expect(batchHtml).not.toContain('ok-target');
    expect(batchHtml).toContain('选择邮件');
    expect(batchHtml).toContain('选择目标');
    expect(batchHtml).toContain('aria-expanded="true"');

    // Batch mode uses the 7-column CSS Grid template shared by header, parent row, and duplicate row.
    expect(batchHtml).toContain(
      'md:grid-cols-[2.25rem_2.25rem_8.5rem_minmax(0,1fr)_12rem_7.25rem_10rem]',
    );
    expect(batchHtml.match(/class="mg-disclosure"/g)).toHaveLength(1);

    const viewHtml = renderZh(
      <MessageDeliveryList {...baseProps} batchMode={false} expandedKeys={new Set(['evt-main'])} />,
    );
    expect(viewHtml).toContain('关联重复 (1)');
    expect(viewHtml).toContain('Duplicate subject');
    expect(viewHtml).not.toContain('失败目标');
    expect(viewHtml).not.toContain('选择邮件');
    expect(viewHtml).not.toContain('选择目标');
    // View mode uses the 6-column CSS Grid template with right-aligned actions and one disclosure.
    expect(viewHtml).toContain('md:grid-cols-[2.25rem_8.5rem_minmax(0,1fr)_12rem_7.25rem_10rem]');
    expect(viewHtml.match(/class="mg-disclosure"/g)).toHaveLength(1);
    expect(viewHtml).toContain('md:justify-end');
    expect(viewHtml).toContain('overflow-hidden rounded-md border border-border/70 bg-canvas/50');

    // Collapsed state keeps the exact same .mg-disclosure mounted with inert for smooth close animation.
    const collapsedHtml = renderZh(
      <MessageDeliveryList {...baseProps} batchMode={false} expandedKeys={new Set()} />,
    );
    expect(collapsedHtml).toContain('class="mg-disclosure" inert="" aria-hidden="true"');
    expect(collapsedHtml).toContain('overflow-x-hidden overflow-y-auto md:overflow-x-auto');
    expect(collapsedHtml).toContain('role="table"');
  });

  it('maps every primary result state to a single localized badge', () => {
    const cases: Array<[MessageDeliveryGroup['result'], string]> = [
      ['delivered', '已送达'],
      ['partial', '部分送达'],
      ['dead_letter', '死信'],
      ['mail_failed', '邮件失败'],
      ['dispatch_failed', '派发失败'],
      ['deduplicated', '已去重'],
      ['processing', '处理中'],
      ['unknown', '未知'],
    ];
    for (const [result, label] of cases) {
      const html = renderZh(
        <MessageResultBadge group={makeGroup({ key: `evt-${result}`, result })} />,
      );
      expect(html).toContain(label);
    }
    const enHtml = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="dark">
        <MessageResultBadge group={makeGroup({ key: 'evt-en', result: 'mail_failed' })} />
      </MgUiProvider>,
    );
    expect(enHtml).toContain('Mail failed');
  });

  it('shows delivery controls using shared form primitives', () => {
    const html = renderZh(<MessageHistory />);
    expect(html).toContain('<button');
    expect(html).not.toMatch(/<(select|input[^>]+type="number")/i);
  });
});

describe('provider proxy form helpers', () => {
  it('never sends a stale URL behind inherit or direct', () => {
    expect(buildProviderProxyPayload('inherit', 'http://ignored:1')).toEqual({
      proxyMode: 'inherit',
      proxyUrl: null,
    });
    expect(buildProviderProxyPayload('direct', 'http://ignored:1')).toEqual({
      proxyMode: 'direct',
      proxyUrl: null,
    });
    expect(buildProviderProxyPayload('custom', ' http://127.0.0.1:7890 ')).toEqual({
      proxyMode: 'custom',
      proxyUrl: 'http://127.0.0.1:7890',
    });
  });

  it('resolves legacy accounts that predate the proxyMode column', () => {
    expect(providerProxyModeOf({ proxyMode: 'direct', proxyUrl: null })).toBe('direct');
    expect(providerProxyModeOf({ proxyMode: 'custom', proxyUrl: null })).toBe('custom');
    expect(providerProxyModeOf({ proxyUrl: 'http://10.0.0.2:8080' })).toBe('custom');
    expect(providerProxyModeOf({ proxyUrl: null })).toBe('inherit');
  });

  it('validates only http(s) proxy URLs and redacts credentials in hints', () => {
    expect(normalizeHttpProxyUrl('https://proxy.example:8443') !== null).toBe(true);
    expect(normalizeHttpProxyUrl('socks5://proxy:1080') !== null).toBe(false);
    expect(normalizeHttpProxyUrl('   ') !== null).toBe(false);
    expect(redactProxyUrlCredentials('http://user:pass@proxy:8080')).toBe('http://***@proxy:8080');
  });
});
