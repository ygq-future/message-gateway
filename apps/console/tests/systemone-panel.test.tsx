import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SystemOneSettingsView } from '@mg/shared/contracts';
import type { AuditRecord } from '../src/api';
import type { MessageDeliveryGroup } from '../src/api/chat';
import { AuditDetailContent } from '../src/features/audit/AuditDetailSections';
import { MessageResultBadge } from '../src/features/chat/MessageDeliveryList';
import { SystemOnePanelView } from '../src/features/ai/SystemOnePanel';
import {
  isSystemOneDirty,
  toSystemOneDraft,
  toSystemOnePayload,
  toSystemOneProbePayload,
  validateSystemOneDraft,
} from '../src/features/ai/systemone-model';

const SETTINGS: SystemOneSettingsView = {
  enabled: true,
  baseUrl: 'https://api.typesafe.ai/v1',
  model: 'jev-latest',
  hasApiKey: true,
  timeoutMs: 1500,
  instantVerifyThreshold: 0.85,
  securityAlertThreshold: 0.8,
  routeSecurityAlerts: true,
  proxyMode: 'custom',
  proxyUrl: 'http://***@127.0.0.1:7891',
  configVersion: 1,
  testState: 'passed',
  qualified: true,
  lastTestAt: '2026-12-22T01:00:00.000Z',
  lastTestLatencyMs: 312,
  lastTestModel: 'jev-1.14.0',
  lastTestError: null,
};

function renderWithUi(element: React.ReactElement, locale: 'zh-CN' | 'en-US' = 'zh-CN'): string {
  return renderToStaticMarkup(<MgUiProvider defaultLocale={locale}>{element}</MgUiProvider>);
}

describe('systemone-model', () => {
  it('detects dirty changes and validates numeric, URL, and custom proxy fields', () => {
    const draft = toSystemOneDraft(SETTINGS);
    expect(isSystemOneDirty(draft, SETTINGS)).toBe(false);
    expect(validateSystemOneDraft(draft)).toEqual({});

    expect(isSystemOneDirty({ ...draft, apiKey: 'ts_new_key' }, SETTINGS)).toBe(true);
    expect(isSystemOneDirty({ ...draft, instantVerifyThreshold: '0.9' }, SETTINGS)).toBe(true);

    const invalid = validateSystemOneDraft({
      ...draft,
      baseUrl: 'ftp://bad.host',
      model: '   ',
      timeoutMs: '50',
      instantVerifyThreshold: '1.2',
      securityAlertThreshold: '-0.1',
      proxyUrl: ' ',
    });
    expect(Object.keys(invalid).sort()).toEqual([
      'baseUrl',
      'instantVerifyThreshold',
      'model',
      'proxyUrl',
      'securityAlertThreshold',
      'timeoutMs',
    ]);
  });

  it('omits empty apiKey on save and clears custom proxyUrl when switching mode', () => {
    const draft = toSystemOneDraft(SETTINGS);
    const keepKey = toSystemOnePayload({ ...draft, proxyMode: 'inherit' });
    expect(keepKey.apiKey).toBeUndefined();
    expect(keepKey.proxyMode).toBe('inherit');
    expect(keepKey.proxyUrl).toBeNull();

    const probe = toSystemOneProbePayload(draft);
    expect(probe).toEqual({ timeoutMs: 1500 });
  });
});

describe('SystemOnePanelView', () => {
  it('renders active status, probe result, redacted test metrics, and no native select/number controls', () => {
    const draft = toSystemOneDraft(SETTINGS);
    const html = renderWithUi(
      <SystemOnePanelView
        settings={SETTINGS}
        draft={draft}
        fieldErrors={{}}
        globalProxyUrl="http://127.0.0.1:7890"
        dirty={false}
        saving={false}
        clearingKey={false}
        probing={false}
        refreshing={false}
        saveError={null}
        probeResult={{
          available: true,
          latencyMs: 312,
          model: 'jev-1.14.0',
          instantVerifyProbability: 0.98,
          kind: 'otp_code',
        }}
        test={{
          sourceType: 'email',
          title: 'Login verification',
          content: 'Your verification code is 654321',
          busy: false,
          result: {
            layer: 'systemone',
            matched: true,
            reason: 'systemone_instant_verify',
            latencyMs: 305,
            redactionMs: 12,
            apiLatencyMs: 293,
            decision: {
              model: 'jev-1.14.0',
              instantVerifyProbability: 0.97,
              urgentSecurityProbability: 0.12,
              kind: 'otp_code',
              kindConfidence: 0.99,
              inputTokens: 480,
            },
            redactionTypes: ['OTP', 'EMAIL'],
          },
          error: null,
        }}
        onChange={() => {}}
        onRefresh={() => {}}
        onSave={() => {}}
        onClearApiKey={() => {}}
        onProbe={() => {}}
        onTestChange={() => {}}
        onRunTest={() => {}}
      />,
    );

    expect(html).toContain('快判运行中');
    expect(html).toContain('312ms');
    expect(html).toContain('jev-1.14.0');
    expect(html).toContain('命中直通');
    expect(html).toContain('OTP');
    expect(html).toContain('EMAIL');
    expect(html).toContain('0.97');
    expect(html).toContain('脱敏 12ms · 接口 293ms');
    expect(html).toContain('data-bwignore="true"');
    expect(html).not.toContain('autoComplete="new-password"');
    expect(html).not.toContain('autocomplete="new-password"');
    expect(html).not.toContain('<select');
    expect(html).not.toContain('type="number"');
  });

  it('locks Layer 1 switch and shows skipped notice when keyless/unprobed', () => {
    const untested: SystemOneSettingsView = {
      ...SETTINGS,
      enabled: false,
      hasApiKey: false,
      testState: 'untested',
      qualified: false,
      lastTestAt: null,
      lastTestLatencyMs: null,
      lastTestModel: null,
    };
    const html = renderWithUi(
      <SystemOnePanelView
        settings={untested}
        draft={toSystemOneDraft(untested)}
        fieldErrors={{}}
        globalProxyUrl={null}
        dirty={false}
        saving={false}
        clearingKey={false}
        probing={false}
        refreshing={false}
        saveError={null}
        probeResult={null}
        test={{
          sourceType: 'email',
          title: 'Cert',
          content: 'Renew soon',
          busy: false,
          result: {
            layer: 'none',
            matched: false,
            latencyMs: 0,
            redactionTypes: [],
            skippedSystemOne: true,
            skipReason: 'disabled',
          },
          error: null,
        }}
        onChange={() => {}}
        onRefresh={() => {}}
        onSave={() => {}}
        onClearApiKey={() => {}}
        onProbe={() => {}}
        onTestChange={() => {}}
        onRunTest={() => {}}
      />,
    );
    expect(html).toContain('未测试');
    expect(html).toContain('未设置（远程端点必填）');
    expect(html).toContain('请先填写并保存 API Key，再探测连通性后才能开启。');
    expect(html).toContain('System One 未开启，仅完成了本地预筛。');
    expect(html).not.toContain('Layer 0');
  });

  it('shows local pre-screen skip explanation when System One was intentionally skipped', () => {
    const html = renderWithUi(
      <SystemOnePanelView
        settings={SETTINGS}
        draft={toSystemOneDraft(SETTINGS)}
        fieldErrors={{}}
        globalProxyUrl={null}
        dirty={false}
        saving={false}
        clearingKey={false}
        probing={false}
        refreshing={false}
        saveError={null}
        probeResult={null}
        test={{
          sourceType: 'email',
          title: 'Weekly digest',
          content: 'Summary of this week',
          busy: false,
          result: {
            layer: 'local',
            matched: false,
            reason: 'no_instant_signal',
            latencyMs: 0,
            redactionTypes: [],
            skippedSystemOne: true,
            skipReason: 'local_filtered',
          },
          error: null,
        }}
        onChange={() => {}}
        onRefresh={() => {}}
        onSave={() => {}}
        onClearApiKey={() => {}}
        onProbe={() => {}}
        onTestChange={() => {}}
        onRunTest={() => {}}
      />,
    );
    expect(html).toContain('无直通信号（跳过复判）');
    expect(html).toContain('本地预筛判定非即时直通消息，已跳过 System One 并直交 Chat AI。');
  });
});

describe('AuditDetailContent fastPath stage', () => {
  it('displays Layer 0 bypass details even when Chat AI status is skipped', () => {
    const audit: AuditRecord = {
      id: 'aud-1',
      eventId: 'evt-1',
      sourceKey: 'inbox',
      sourceType: 'email',
      origin: 'internal',
      status: 'dispatched',
      aiStatus: 'skipped',
      occurredAt: '2026-12-22T01:00:00.000Z',
      receivedAt: '2026-12-22T01:00:01.000Z',
      createdAt: 1_700_000_000_000,
      hasRawPayload: false,
      subject: 'Login verification',
      senderName: 'Linear',
      senderAddress: 'auth@linear.example',
      recipientName: null,
      recipientAddress: null,
      sourceMailbox: null,
      sourceMailboxAddress: null,
      sourceFolder: null,
      ingress: {
        origin: 'internal',
        sourceKey: 'inbox',
        receivedAt: '2026-12-22T01:00:01.000Z',
        bodyBytes: 120,
        headers: {},
        rawPayload: 'omitted',
        rawPayloadTruncated: false,
      },
      normalized: {
        event: {
          schemaVersion: 1,
          eventId: 'evt-1',
          idempotencyKey: 'idem-1',
          sourceType: 'email',
          sourceKey: 'inbox',
          occurredAt: '2026-12-22T01:00:00.000Z',
          receivedAt: '2026-12-22T01:00:01.000Z',
          sender: { name: 'Linear', address: 'auth@linear.example' },
          title: 'Login verification',
          content: 'Your code is {{OTP_1}}',
          tags: [],
          metadata: {},
        },
      },
      redaction: { totalHits: 0, byType: {}, byField: {}, hits: [] },
      ai: {
        status: 'skipped',
        policy: 'inherit',
        aiEnabled: false,
        externalRequestMade: false,
        latencyMs: 0,
        fallbackApplied: false,
        fastPath: {
          layer: 'systemone',
          matched: true,
          reason: 'systemone_instant_verify',
          latencyMs: 318,
          model: 'jev-1.14.0',
          instantVerifyProbability: 0.96,
          urgentSecurityProbability: 0.14,
          kind: 'verify_link',
          kindConfidence: 0.99,
        },
      },
      routing: { suppressed: false, matchedRules: [], routes: [] },
      rawPayloadExpiresAt: null,
    };
    const group: MessageDeliveryGroup = {
      key: 'event:evt-1',
      eventId: 'evt-1',
      mail: null,
      deliveries: [],
      audit,
      receivedAt: '2026-12-22T01:00:01.000Z',
      sourceKey: 'inbox',
      jobStatus: null,
      result: 'dispatched',
      bucket: 'delivered',
      duplicates: [],
    };
    const noop = () => {};
    const html = renderWithUi(
      <AuditDetailContent
        group={group}
        audit={audit}
        loadingAudit={false}
        error={null}
        deliveryOutcome={null}
        gatewayDeliveries={[]}
        revealOriginal={false}
        onToggleReveal={noop}
        retryingId={null}
        mailBusy={null}
        onRetryTarget={noop}
        onRetryMail={noop}
        onPurgeMail={noop}
      />,
    );
    expect(html).toContain('System One');
    expect(html).toContain('直通跳过 Chat AI');
    expect(html).toContain('即时验证直通');
    expect(html).toContain('318ms');
    expect(html).toContain('0.96');
  });

  it('shows 直通送达 in MessageResultBadge when fast-path bypassed Chat AI', () => {
    const html = renderWithUi(
      <MessageResultBadge
        group={{
          key: 'evt-fp',
          eventId: 'evt-fp',
          sourceKey: 'inbox',
          receivedAt: '2026-12-22T01:00:01.000Z',
          mail: null,
          audit: {
            id: 'aud-fp',
            eventId: 'evt-fp',
            sourceKey: 'inbox',
            sourceType: 'email',
            origin: 'internal',
            status: 'dispatched',
            aiStatus: 'skipped',
            occurredAt: '2026-12-22T01:00:00.000Z',
            receivedAt: '2026-12-22T01:00:01.000Z',
            createdAt: 1_700_000_000_000,
            hasRawPayload: false,
            subject: 'Login verification',
            senderName: 'Linear',
            senderAddress: null,
            recipientName: null,
            recipientAddress: null,
            sourceMailbox: null,
            sourceMailboxAddress: null,
            sourceFolder: null,
            fastPathMatched: true,
            fastPathLayer: 'systemone',
          },
          deliveries: [],
          jobStatus: null,
          result: 'delivered',
          bucket: 'delivered',
          duplicates: [],
        }}
      />,
    );
    expect(html).toContain('直通送达');
    expect(html).toContain('System One');
  });
});
