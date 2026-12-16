import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PushErrorDiagnostic } from './api';
import { App } from './App';
import { BindingWizard } from './components/BindingWizard';
import { DiagnosticBanner } from './components/DiagnosticBanner';
import { Step3BindAliasPanel, Step4TestPushPanel } from './components/wizard/BindAndTestSteps';
import {
  Step1CredentialsPanel,
  Step2CapturePanel,
} from './components/wizard/CredentialsAndCaptureSteps';
import { ChannelsPage } from './pages/ChannelsPage';
import { DeliveriesPage } from './pages/DeliveriesPage';
import { OverviewPage } from './pages/OverviewPage';
import { ProvidersPage } from './pages/ProvidersPage';
import { SettingsPage } from './pages/SettingsPage';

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

  it('renders all 5 pages, App shell, and 4-step guided wizard panels with zero raw native controls', () => {
    const surfaces = [
      <App key="app" />,
      <OverviewPage key="overview" onNavigate={() => {}} onStartWizard={() => {}} />,
      <ProvidersPage key="providers" />,
      <ChannelsPage key="channels" />,
      <DeliveriesPage key="deliveries" />,
      <SettingsPage key="settings" />,
      <BindingWizard
        key="wizard"
        accounts={[
          {
            id: 'acc-1',
            providerType: 'qq_official',
            name: 'QQ Ops',
            enabled: true,
            config: { appId: '1020001' },
            proxyMode: 'inherit',
            proxyUrl: null,
            hasSecret: true,
            createdAt: '2026-12-10T00:00:00.000Z',
            updatedAt: '2026-12-10T00:00:00.000Z',
          },
        ]}
        channels={[
          {
            id: 'ch-1',
            alias: 'important_alert',
            displayName: '重要告警',
            description: null,
            enabled: true,
            bindingCount: 0,
            activeBindingCount: 0,
            bindings: [],
            createdAt: '2026-12-10T00:00:00.000Z',
            updatedAt: '2026-12-10T00:00:00.000Z',
          },
        ]}
        onAccountsChanged={async () => {}}
        onChannelsChanged={async () => {}}
        onClose={() => {}}
      />,
      <Step1CredentialsPanel
        key="s1"
        accounts={[]}
        accountMode="create"
        selectedAccountId=""
        draftType="qq_official"
        draftName=""
        draftAppId=""
        draftAppSecret=""
        draftSandbox={false}
        draftBotToken=""
        draftProxyMode="inherit"
        draftProxyUrl=""
        globalProxyUrl="http://127.0.0.1:7890"
        verifying={false}
        verifyResp={null}
        error={null}
        onAccountModeChange={() => {}}
        onSelectAccount={() => {}}
        onDraftTypeChange={() => {}}
        onDraftNameChange={() => {}}
        onDraftAppIdChange={() => {}}
        onDraftAppSecretChange={() => {}}
        onDraftSandboxChange={() => {}}
        onDraftBotTokenChange={() => {}}
        onDraftProxyModeChange={() => {}}
        onDraftProxyUrlChange={() => {}}
        onVerify={() => {}}
      />,
      <Step2CapturePanel
        key="s2"
        providerType="qq_official"
        hasAccount
        captureMode="auto"
        session={{
          id: 'sess-1',
          providerAccountId: 'acc-1',
          providerAccountName: 'QQ Ops',
          providerType: 'qq_official',
          code: '482910',
          commandText: 'BIND 482910',
          status: 'listening',
          ttlSeconds: 120,
          createdAt: '2026-12-10T00:00:00.000Z',
          expiresAt: '2026-12-10T00:02:00.000Z',
          remainingMs: 95_000,
          matchedTarget: null,
          error: null,
          diagnostic: null,
        }}
        startingSession={false}
        countdownSec={95}
        targetType="c2c"
        targetId=""
        targetLabel=""
        onCaptureModeChange={() => {}}
        onStartListener={() => {}}
        onCancelListener={() => {}}
        onTargetTypeChange={() => {}}
        onTargetIdChange={() => {}}
        onTargetLabelChange={() => {}}
      />,
      <Step3BindAliasPanel
        key="s3"
        accountName="QQ Ops"
        targetType="c2c"
        targetId="OPENID_1"
        targetLabel="Alice"
        channels={[]}
        aliasMode="create"
        selectedAliasId=""
        newAliasSlug="important_alert"
        newAliasDisplayName="重要告警"
        newAliasDesc=""
        saving={false}
        notice={null}
        error={null}
        onAliasModeChange={() => {}}
        onSelectAlias={() => {}}
        onNewAliasSlugChange={() => {}}
        onNewAliasDisplayNameChange={() => {}}
        onNewAliasDescChange={() => {}}
        onTargetLabelChange={() => {}}
        onSaveBinding={() => {}}
      />,
      <Step4TestPushPanel
        key="s4"
        title="Test"
        content="Hello"
        format="markdown"
        sending={false}
        result={{
          ok: false,
          delivered: false,
          latencyMs: 210,
          error: 'markdown permission denied',
          diagnostic: SAMPLE_DIAGNOSTIC,
        }}
        onTitleChange={() => {}}
        onContentChange={() => {}}
        onFormatChange={() => {}}
        onSend={() => {}}
      />,
    ];

    for (const surface of surfaces) {
      const html = renderToStaticMarkup(
        <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
          {surface}
        </MgUiProvider>,
      );
      expect(html.length).toBeGreaterThan(20);
      expect(html).not.toMatch(/<select[\s>]/i);
      expect(html).not.toMatch(/<input[^>]+type="number"/i);
      // Base UI Switch/Checkbox render an aria-hidden proxy input for form submission;
      // ensure no visible bare native checkbox input is emitted.
      const checkboxTags = html.match(/<input[^>]+type="checkbox"[^>]*>/gi) ?? [];
      for (const tag of checkboxTags) {
        expect(tag).toContain('aria-hidden="true"');
      }
    }
    const step2Html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        {surfaces[8]}
      </MgUiProvider>,
    );
    expect(step2Html).toContain('BIND 482910');
    expect(step2Html).toContain('role="progressbar"');

    const step1Html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        {surfaces[7]}
      </MgUiProvider>,
    );
    const step3Html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        {surfaces[9]}
      </MgUiProvider>,
    );
    expect(step1Html).toContain('role="radiogroup"');
    expect(step2Html).toContain('role="radiogroup"');
    expect(step3Html).toContain('role="radiogroup"');

    const overviewHtml = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        {surfaces[1]}
      </MgUiProvider>,
    );
    expect(overviewHtml).toContain('sticky top-13');
  });
});
