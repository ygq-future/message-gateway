import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  deliveryChannelNames,
  formatDeliveryChannelOption,
  gatewayApi,
  type DeliveryJob,
  type PushErrorDiagnostic,
} from './api';
import { ProvidersPanel } from './ProvidersPage';
import { DeliveriesPage } from './DeliveriesPage';
import { DiagnosticBanner } from './components/DiagnosticBanner';
import { MessageDeliveryList } from './MessageDeliveryList';
import type { OutboxEntry } from '../mail/api';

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
    const zhHtml = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <DiagnosticBanner diagnostic={SAMPLE_DIAGNOSTIC} />
      </MgUiProvider>,
    );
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

  it('renders the unified delivery console with combined filters and no outbox tab', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <DeliveriesPage embedded />
      </MgUiProvider>,
    );
    expect(html).toContain('全部接收位置');
    expect(html).toContain('全部目标状态');
    expect(html).toContain('全部邮件状态');
    expect(html).not.toContain('全部目标投递');
    expect(html).not.toContain('邮件入队');
  });

  it('requests unified message deliveries with combined filters on the hub route', async () => {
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
            summary: {
              pending: 0,
              processing: 0,
              retrying: 0,
              delivered: 0,
              deadLetter: 0,
              all: 0,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    }) as typeof fetch;
    try {
      const response = await gatewayApi.listMessageDeliveries({
        limit: 20,
        offset: 40,
        channelAlias: 'dest-tg-abc',
        status: 'dead_letter',
        mailStatus: 'failed',
      });
      expect(response.ok).toBe(true);
      const input = calls[0]?.input;
      if (typeof input !== 'string') throw new Error('expected string request URL');
      const url = new URL(input, 'http://localhost');
      expect(url.pathname).toBe('/api/message-deliveries');
      expect(url.searchParams.get('limit')).toBe('20');
      expect(url.searchParams.get('offset')).toBe('40');
      expect(url.searchParams.get('channelAlias')).toBe('dest-tg-abc');
      expect(url.searchParams.get('status')).toBe('dead_letter');
      expect(url.searchParams.get('mailStatus')).toBe('failed');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('renders mail-only and webhook-only groups with expanded mail and target details', () => {
    const mail: OutboxEntry = {
      id: 'mail-1',
      eventId: 'evt-mail',
      idempotencyKey: 'idem-1',
      sourceKey: 'src',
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
    };
    const job: DeliveryJob = {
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
    };
    const noop = () => {};
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <MessageDeliveryList
          items={[
            { key: 'evt-mail', eventId: 'evt-mail', mail, deliveries: [] },
            { key: 'evt-webhook', eventId: 'evt-webhook', mail: null, deliveries: [job] },
          ]}
          loading={false}
          expandedKeys={new Set(['evt-mail', 'evt-webhook'])}
          selectedMailIds={new Set()}
          selectedTargetIds={new Set()}
          redrivingId={null}
          retryingMailId={null}
          channelName={(item) => item.channelAlias}
          onToggleExpand={noop}
          onToggleMail={noop}
          onToggleTarget={noop}
          onRetryMail={noop}
          onPurgeMail={noop}
          onInspect={noop}
          onRedriveTarget={noop}
        />
      </MgUiProvider>,
    );
    expect(html).toContain('Mail subject');
    expect(html).toContain('该邮件尚未产生目标投递记录');
    expect(html).toContain('smtp boom');
    expect(html).toContain('Webhook event title');
    expect(html).toContain('该事件没有邮件入队记录');
    expect(html).toContain('telegram rejected');
  });

  it('shows delivery and bot controls using shared form primitives', () => {
    for (const page of [<ProvidersPanel key="providers" />, <DeliveriesPage key="deliveries" />]) {
      const html = renderToStaticMarkup(
        <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
          {page}
        </MgUiProvider>,
      );
      expect(html).toContain('<button');
      expect(html).not.toMatch(/<(select|input[^>]+type="number")/i);
    }
  });
});
