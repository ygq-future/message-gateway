import type { ProviderAccount } from '@mg/shared/contracts';
import { describe, expect, it } from 'bun:test';
import { MgUiProvider, createTranslator } from '@mg/ui';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { DestinationQuickForm } from '../src/features/destination/DestinationQuickWizard';
import {
  deriveDestinationName,
  inferManualTarget,
  resolveCapturedTarget,
  resolvePlatformDefaults,
  validateDestinationDraft,
} from '../src/features/destination/destination-model';
import {
  buildDestinationOptions,
  resolveAutoPreselect,
  requiresGroupConfirmation,
  toggleAliasSelection,
} from '../src/features/routing/selection';
import { RoutingTargetPicker } from '../src/features/routing/RoutingTargetPicker';

const t = createTranslator('zh-CN');

const TELEGRAM_BOT: ProviderAccount = {
  id: 'bot-tg-1',
  name: 'Ops TG Bot',
  providerType: 'telegram',
  enabled: true,
  config: {},
  proxyMode: 'inherit',
  proxyUrl: null,
  hasSecret: true,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const QQ_BOT: ProviderAccount = {
  id: 'bot-qq-1',
  name: 'Ops QQ Bot',
  providerType: 'qq_official',
  enabled: true,
  config: { appId: 'qq-app-1' },
  proxyMode: 'inherit',
  proxyUrl: null,
  hasSecret: true,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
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
      accountName: 'Ops TG Bot',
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
      accountName: 'Ops QQ Bot',
      isGroup: true,
    },
  ],
};

describe('DestinationQuickWizard compact single-form helpers', () => {
  it('defaults to new credentials while pre-filling an explicit reuse choice', () => {
    const tg = resolvePlatformDefaults('telegram', [TELEGRAM_BOT, QQ_BOT]);
    expect(tg.mode).toBe('new');
    expect(tg.defaultProviderId).toBe('bot-tg-1');
    expect(tg.matching).toHaveLength(1);

    const qq = resolvePlatformDefaults('qq_official', [TELEGRAM_BOT]);
    expect(qq.mode).toBe('new');
    expect(qq.defaultProviderId).toBe('');
    expect(resolvePlatformDefaults('telegram', [{ ...TELEGRAM_BOT, enabled: false }]).mode).toBe(
      'new',
    );
  });

  it('turns a guided-binding capture into a target draft with group detection', () => {
    expect(
      resolveCapturedTarget(
        {
          matchedTarget: {
            targetId: 'GROUP_9',
            targetType: 'group',
            chatKind: 'group',
            senderName: '研发群',
            capturedAt: '2026-12-01T00:00:00.000Z',
          },
        },
        'qq_official',
      ),
    ).toEqual({
      targetType: 'group',
      targetId: 'GROUP_9',
      targetLabel: '研发群',
      chatKind: 'group',
    });

    // Infers private kind from target type when chatKind is absent.
    expect(
      resolveCapturedTarget(
        {
          matchedTarget: {
            targetId: '20002',
            targetType: 'chat',
            senderName: 'Bob',
            capturedAt: '2026-12-01T00:00:00.000Z',
          },
        },
        'telegram',
      ),
    ).toEqual({ targetType: 'chat', targetId: '20002', targetLabel: 'Bob', chatKind: 'private' });

    expect(resolveCapturedTarget({ matchedTarget: null }, 'telegram')).toBeNull();
  });

  it('keeps manual binding in the same draft shape and infers chat kind', () => {
    expect(inferManualTarget('telegram', 'chat', ' -100123456 ')).toEqual({
      targetType: 'chat',
      targetId: '-100123456',
      targetLabel: '',
      chatKind: 'group',
    });
    expect(inferManualTarget('telegram', 'chat', '12345', '私聊')).toEqual({
      targetType: 'chat',
      targetId: '12345',
      targetLabel: '私聊',
      chatKind: 'private',
    });
    expect(inferManualTarget('qq_official', 'group', 'OPENID_1', '团队')).toEqual({
      targetType: 'group',
      targetId: 'OPENID_1',
      targetLabel: '团队',
      chatKind: 'group',
    });
    expect(inferManualTarget('qq_official', 'group', '   ')).toBeNull();
  });

  it('auto-names destinations from the target label with a platform fallback', () => {
    expect(
      deriveDestinationName({
        platform: 'telegram',
        targetId: '20002',
        targetLabel: ' 我的私聊 ',
        chatKind: 'private',
      }),
    ).toBe('我的私聊');
    expect(
      deriveDestinationName({
        platform: 'telegram',
        targetId: '-100200300',
        targetLabel: '',
        chatKind: 'group',
      }),
    ).toBe('Telegram Group 200300');
    expect(
      deriveDestinationName({
        platform: 'qq_official',
        targetId: 'OPENID_987654',
        chatKind: 'private',
      }),
    ).toBe('QQ Chat 987654');
  });

  it('blocks saving until a provider, target and group confirmation exist', () => {
    const target = {
      targetType: 'chat' as const,
      targetId: '10001',
      targetLabel: 'Me',
      chatKind: 'private' as const,
    };
    expect(validateDestinationDraft({ providerAccountId: '', target, groupConfirmed: false })).toBe(
      'provider',
    );
    expect(
      validateDestinationDraft({
        providerAccountId: 'bot-tg-1',
        target: null,
        groupConfirmed: false,
      }),
    ).toBe('target');
    expect(
      validateDestinationDraft({ providerAccountId: 'bot-tg-1', target, groupConfirmed: false }),
    ).toBeNull();

    const groupTarget = { ...target, targetType: 'group' as const, chatKind: 'group' as const };
    expect(
      validateDestinationDraft({
        providerAccountId: 'bot-tg-1',
        target: groupTarget,
        groupConfirmed: false,
      }),
    ).toBe('group');
    expect(
      validateDestinationDraft({
        providerAccountId: 'bot-tg-1',
        target: groupTarget,
        groupConfirmed: true,
      }),
    ).toBeNull();
  });

  it('defaults to new credentials and offers explicit reuse of an existing bot', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <DestinationQuickForm initialProviders={[TELEGRAM_BOT]} />
      </MgUiProvider>,
    );
    expect(html).toContain('Bot Token');
    expect(html).toContain('添加新机器人凭证');
    expect(html).toContain('复用已有机器人');
    expect(html).toContain('验证凭证并开始绑定');
    // Auto/manual are parallel visible choices, never nested under details.
    expect(html).toContain('向机器人发口令自动识别（推荐）');
    expect(html).toContain('手动填写目标 ID');
    expect(html).not.toContain('<details');
    expect(html).not.toMatch(/<form[\s>]/i);
    expect(html).not.toMatch(/<button(?![^>]*type="button")/i);
  });

  it('reuses the selected existing bot when opened from a provider row', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <DestinationQuickForm initialProviders={[TELEGRAM_BOT]} initialProviderId="bot-tg-1" />
      </MgUiProvider>,
    );
    expect(html).toContain('Ops TG Bot');
    expect(html).not.toContain('Bot Token');
    expect(html).toContain('开启临时绑定监听');
    expect(html).not.toContain('<details');
    expect(html).not.toMatch(/<form[\s>]/i);
    expect(html).not.toMatch(/<button(?![^>]*type="button")/i);
  });

  it('asks for a one-time credential and a single verify+bind action when no bot exists', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <DestinationQuickForm initialProviders={[]} />
      </MgUiProvider>,
    );
    expect(html).toContain('Bot Token');
    expect(html).toContain('验证凭证并开始绑定');
    expect(html).not.toMatch(/<form[\s>]/i);
    expect(html).not.toMatch(/<button(?![^>]*type="button")/i);
  });
});

describe('RoutingTargetPicker inline editing and confirmations', () => {
  it('auto-preselects a single personal destination once and stays cancelled', () => {
    const first = resolveAutoPreselect({
      allowAutoPreselect: true,
      alreadyApplied: false,
      selectedAliases: [],
      destinations: [PERSONAL_DEST],
    });
    expect(first).toEqual({ alias: 'tg-personal', applied: true });

    // After the operator clears it, the latch prevents re-selecting.
    const afterCancel = resolveAutoPreselect({
      allowAutoPreselect: true,
      alreadyApplied: true,
      selectedAliases: [],
      destinations: [PERSONAL_DEST],
    });
    expect(afterCancel).toEqual({ alias: null, applied: true });

    // Never preselect groups or ambiguous choices.
    expect(
      resolveAutoPreselect({
        allowAutoPreselect: true,
        alreadyApplied: false,
        selectedAliases: [],
        destinations: [GROUP_DEST],
      }),
    ).toEqual({ alias: null, applied: true });
    expect(
      resolveAutoPreselect({
        allowAutoPreselect: true,
        alreadyApplied: false,
        selectedAliases: [],
        destinations: [PERSONAL_DEST, { ...PERSONAL_DEST, id: 'dest-p2', alias: 'tg-2' }],
      }),
    ).toEqual({ alias: null, applied: true });

    // No preselection when the parent is editing an existing binding.
    expect(
      resolveAutoPreselect({
        allowAutoPreselect: false,
        alreadyApplied: false,
        selectedAliases: [],
        destinations: [PERSONAL_DEST],
      }),
    ).toEqual({ alias: null, applied: false });

    // Wait until destinations have loaded instead of latching prematurely.
    expect(
      resolveAutoPreselect({
        allowAutoPreselect: true,
        alreadyApplied: false,
        selectedAliases: [],
        destinations: [],
      }),
    ).toEqual({ alias: null, applied: false });
  });

  it('supports multi-select toggling without duplicates', () => {
    let selected: string[] = [];
    selected = toggleAliasSelection(selected, 'tg-personal', true);
    selected = toggleAliasSelection(selected, 'qq-group', true);
    selected = toggleAliasSelection(selected, 'tg-personal', true);
    expect(selected).toEqual(['tg-personal', 'qq-group']);
    selected = toggleAliasSelection(selected, 'tg-personal', false);
    expect(selected).toEqual(['qq-group']);
  });

  it('requires explicit confirmation for group chats but not personal destinations', () => {
    expect(requiresGroupConfirmation(GROUP_DEST)).toBe(true);
    expect(requiresGroupConfirmation(PERSONAL_DEST)).toBe(false);
    expect(
      requiresGroupConfirmation({
        ...PERSONAL_DEST,
        kind: 'group',
        hasGroupTarget: true,
      }),
    ).toBe(true);
  });

  it('builds destination options with kind details and disabled warnings', () => {
    const options = buildDestinationOptions(
      [PERSONAL_DEST, GROUP_DEST, { ...PERSONAL_DEST, alias: 'off', enabled: false }],
      t,
    );
    expect(options[0]).toMatchObject({
      value: 'tg-personal',
      label: 'Personal Telegram',
    });
    expect(options[0]?.description).toContain('个人');
    expect(options[1]?.description).toContain('群聊');
    expect(options[1]?.description).toContain('Team Group · QQ 官方 Bot（Ops QQ Bot）');
    expect(options[2]?.description).toContain('已停用');
  });

  it('renders a single-line compact trigger that expands the same-layer picker', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RoutingTargetPicker
          compact
          selectedAliases={[]}
          onChange={() => {}}
          destinations={[PERSONAL_DEST, GROUP_DEST]}
          allowAutoPreselect={false}
        />
      </MgUiProvider>,
    );
    expect(html).toContain('未选择接收位置');
    expect(html).toContain('aria-expanded="false"');
    // Collapsed: the destination list is not rendered yet, and no drawer/dialog exists.
    expect(html).not.toContain('Personal Telegram');
    expect(html).not.toMatch(/role="dialog"/);
    expect(html).not.toMatch(/<form[\s>]/i);
    expect(html).not.toMatch(/<button(?![^>]*type="button")/i);
  });

  it('renders the list, group warning and cancellable auto-preselect notice in place', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RoutingTargetPicker
          selectedAliases={['tg-personal']}
          onChange={() => {}}
          destinations={[PERSONAL_DEST, GROUP_DEST]}
          allowAutoPreselect
        />
      </MgUiProvider>,
    );
    expect(html).toContain('Personal Telegram');
    expect(html).toContain('已自动预选唯一的可用个人接收位置');
    expect(html).toContain('取消预选');
    expect(html).not.toContain('Alerts Group');
    expect(html).not.toContain('包含群聊');
    expect(html).not.toMatch(/role="dialog"/);
    expect(html).not.toMatch(/<form[\s>]/i);
  });

  it('shows the group warning when a group destination is selected', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RoutingTargetPicker
          selectedAliases={['qq-group']}
          onChange={() => {}}
          destinations={[PERSONAL_DEST, GROUP_DEST]}
        />
      </MgUiProvider>,
    );
    expect(html).toContain('包含群聊');
    expect(html).not.toContain('已自动预选');
  });
});

// Keep the translator import exercised to mirror the app locale shape.
void t;
