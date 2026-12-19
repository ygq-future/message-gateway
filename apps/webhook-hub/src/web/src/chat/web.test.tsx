import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { deliveryChannelNames, formatDeliveryChannelOption, type PushErrorDiagnostic } from './api';
import { ProvidersPanel } from './ProvidersPage';
import { DeliveriesPage } from './DeliveriesPage';
import { DiagnosticBanner } from './components/DiagnosticBanner';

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
