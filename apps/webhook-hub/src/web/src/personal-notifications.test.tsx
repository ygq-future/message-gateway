import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { AiReadinessProvider } from './ai-readiness';
import type { AiReadinessState } from './api';
import { isSinglePersonalDestinationAutoSelectable } from './components/routing/model';
import { SourceNotificationSection } from './components/SourceNotificationSection';
import { INITIAL_SOURCE_NOTIFICATION_DRAFT } from './components/source/model';
import { OUTCOME_TONE } from './presentation';
import { SourceNotificationControls } from './components/source/SourceNotificationControls';
import type { SourceNotificationSummary } from './api';

const UNREADY_AI: AiReadinessState = {
  ready: false,
  canEnableMaster: false,
  masterEnabled: false,
  reason: 'no_providers',
  totalProviderCount: 0,
  enabledProviderCount: 0,
  qualifiedProviderCount: 0,
  qualifiedProviderIds: [],
  untestedEnabledCount: 0,
  staleEnabledCount: 0,
  failedEnabledCount: 0,
  affectedRuleCount: 0,
  affectedRules: [],
};

const PERSONAL_DEST: ChannelAliasSummary = {
  id: 'dest-p1',
  alias: 'tg-personal',
  displayName: 'Personal Telegram',
  enabled: true,
  kind: 'destination',
  hasGroupTarget: false,
  status: 'active',
  bindingCount: 1,
  providers: ['telegram'],
  targets: [
    {
      targetType: 'chat',
      targetId: '10001',
      label: 'Me',
      providerType: 'telegram',
      accountName: 'TG Bot',
      isGroup: false,
    },
  ],
};

const GROUP_DEST: ChannelAliasSummary = {
  id: 'dest-g1',
  alias: 'qq-group',
  displayName: 'Alerts Group',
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
      label: 'Team Group',
      providerType: 'qq_official',
      accountName: 'QQ Bot',
      isGroup: true,
    },
  ],
};

describe('Personal notification UI safeguards', () => {
  it('auto-preselects ONLY when a single active personal destination exists (never group chats or mixed groups)', () => {
    expect(isSinglePersonalDestinationAutoSelectable([PERSONAL_DEST])?.alias).toBe('tg-personal');
    // Group chat must NEVER auto-preselect
    expect(isSinglePersonalDestinationAutoSelectable([GROUP_DEST])).toBeNull();
    // Group collection must NEVER auto-preselect
    expect(
      isSinglePersonalDestinationAutoSelectable([
        { ...PERSONAL_DEST, id: 'grp-1', kind: 'group', hasGroupTarget: false },
      ]),
    ).toBeNull();
    // Two personal destinations -> operator chooses explicitly
    expect(
      isSinglePersonalDestinationAutoSelectable([
        PERSONAL_DEST,
        { ...PERSONAL_DEST, id: 'dest-p2', alias: 'qq-personal' },
      ]),
    ).toBeNull();
  });

  it('keeps retry and the selected notification mode visible when saving a source partially succeeds', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AiReadinessProvider initialReadiness={UNREADY_AI}>
          <SourceNotificationSection
            draft={{
              ...INITIAL_SOURCE_NOTIFICATION_DRAFT,
              enableNotify: true,
              targetChannelAliases: ['tg-personal'],
            }}
            onChange={() => {}}
            destinations={[PERSONAL_DEST, GROUP_DEST]}
            onDestinationCreated={() => {}}
            partialSaveError="HTTP 500 timeout"
            onRetry={() => {}}
          />
        </AiReadinessProvider>
      </MgUiProvider>,
    );
    expect(html).toContain('来源已保存，通知未启用');
    expect(html).toContain('重试保存通知');
    expect(html).toContain('全部发送原文');
    expect(html).toContain('Personal Telegram');
    expect(html).not.toContain('Alerts Group');
    expect(html).not.toContain('仅采集');
    expect(html).not.toMatch(/<select[\s>]/i);
  });

  it('offers setup only for an unconfigured source and keeps paused recipients visible', () => {
    const base: SourceNotificationSummary = {
      sourceRef: 'webhook:repo',
      kind: 'none',
      mode: null,
      ruleId: null,
      ruleVersion: null,
      rules: [],
      activeRuleCount: 0,
      paused: false,
      pausedAt: null,
      targetChannelAliases: [],
    };
    const render = (summary: SourceNotificationSummary) =>
      renderToStaticMarkup(
        <MgUiProvider defaultLocale="zh-CN" defaultTheme="dark">
          <SourceNotificationControls
            summary={summary}
            sourceRef={summary.sourceRef}
            sourceLabel="GitHub"
            destinations={[PERSONAL_DEST]}
            onRefresh={async () => {}}
            onDestinationCreated={() => {}}
          />
        </MgUiProvider>,
      );
    const empty = render(base);
    expect(empty).toContain('未设置通知');
    expect(empty).toContain('设置通知');
    expect(empty).not.toContain('仅采集');
    expect(empty).not.toContain('role="switch"');
    const paused = render({
      ...base,
      kind: 'simple',
      mode: 'direct',
      activeRuleCount: 1,
      ruleId: 'repo-alerts',
      ruleVersion: 1,
      targetChannelAliases: ['tg-personal'],
      paused: true,
    });
    expect(paused).toContain('Personal Telegram');
    expect(paused).toContain('aria-checked="false"');
    const shared = render({
      ...base,
      kind: 'complex',
      activeRuleCount: 1,
      rules: [
        {
          id: 'multi',
          name: 'Repo',
          enabled: true,
          version: 1,
          mode: 'direct',
          targetChannelAliases: ['tg-personal'],
          shared: true,
          impactedSourceCount: 2,
          hasExtraConditions: false,
        },
      ],
    });
    expect(shared).not.toContain('全部发送原文');
    expect(shared).toContain('aria-checked="true"');
  });

  it('never uses delivered/success tone for Gateway 202 dispatched receipt', () => {
    expect(OUTCOME_TONE.dispatched).not.toBe('success');
    expect(OUTCOME_TONE.delivered).toBe('success');
    expect(OUTCOME_TONE.partial_delivered).toBe('warning');
    expect(OUTCOME_TONE.failed).toBe('danger');
  });

  it('shows an unset notification state without collect-only or forced targets', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AiReadinessProvider initialReadiness={UNREADY_AI}>
          <SourceNotificationSection
            draft={INITIAL_SOURCE_NOTIFICATION_DRAFT}
            onChange={() => {}}
            destinations={[PERSONAL_DEST]}
            onDestinationCreated={() => {}}
            isNew
          />
        </AiReadinessProvider>
      </MgUiProvider>,
    );
    expect(html).toContain('未设置通知');
    expect(html).toContain('设置通知');
    expect(html).toContain('消息仍会采集记录，但不会发送通知');
    expect(html).not.toContain('仅采集');
    expect(html).not.toContain('停止通知');
    expect(html).not.toContain('Personal Telegram');
  });
});
