import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DryRunResult } from './api';
import { App } from './App';
import { StageTimeline } from './components/dry-run/StageTimeline';
import { AiPage } from './pages/AiPage';
import { AuditsPage } from './pages/AuditsPage';
import { DryRunPage } from './pages/DryRunPage';
import { OverviewPage } from './pages/OverviewPage';
import { RedactionPage } from './pages/RedactionPage';
import { RoutingPage } from './pages/RoutingPage';
import { SettingsPage } from './pages/SettingsPage';
import { SourcesPage } from './pages/SourcesPage';
import { placeholderSegments, restorationSegments } from './presentation';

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
        summary: 'Code {{OTP_abc123}}',
        reason: 'time-sensitive',
        tags: [],
      },
      output: {
        shouldNotify: true,
        urgency: 'high',
        category: 'otp',
        summary: 'Code 654321',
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
          maskPushContent: false,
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
          maskPushContent: false,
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
  <OverviewPage key="overview" onNavigate={() => {}} />,
  <SourcesPage key="sources" />,
  <RedactionPage key="redaction" />,
  <AiPage key="ai" />,
  <RoutingPage key="routing" />,
  <DryRunPage key="dry-run" seed={null} />,
  <AuditsPage key="audits" onImportAudit={() => {}} />,
  <SettingsPage key="settings" />,
];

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

  it('renders every console page with bilingual headers', () => {
    const zhTitles = [
      'Webhook 中枢总览',
      '接入源',
      '隐私脱敏',
      'AI 节点',
      '路由规则',
      'Dry-Run 模拟台',
      '审计日志',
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
        <OverviewPage onNavigate={() => {}} />
      </MgUiProvider>,
    );
    expect(enHtml).toContain('Webhook Hub Overview');
    expect(enHtml).toContain('Ready');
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
    expect(html).toContain('将派发');
    expect(html).toContain('Code 654321');
    expect(html).toContain('8');
    expect(html).toContain('{{OTP_abc123}}');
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
});
