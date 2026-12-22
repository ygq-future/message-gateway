import { describe, expect, test } from 'bun:test';
import { FormField, MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { BotDestinationsPanel } from '../src/features/destination/BotDestinationsPanel';
import { RedactionPage } from '../src/pages/RedactionPage';
import { resolveSettingsTabFromPath, settingsTabPath } from '../src/pages/settings-tabs';

describe('settings sub-routing helpers', () => {
  test('resolves canonical /settings/:tab paths and legacy /redaction alias', () => {
    expect(resolveSettingsTabFromPath('/settings/privacy')).toBe('privacy');
    expect(resolveSettingsTabFromPath('/settings/redaction')).toBe('redaction');
    expect(resolveSettingsTabFromPath('/settings/backup/')).toBe('backup');
    expect(resolveSettingsTabFromPath('/redaction')).toBe('redaction');
    expect(resolveSettingsTabFromPath('/settings')).toBeNull();
    expect(resolveSettingsTabFromPath('/settings/unknown')).toBeNull();
    expect(resolveSettingsTabFromPath('/sources')).toBeNull();
  });

  test('formats canonical settings tab path', () => {
    expect(settingsTabPath('redaction')).toBe('/settings/redaction');
    expect(settingsTabPath('backup')).toBe('/settings/backup');
  });
});

describe('embedded RedactionPage and merged BotDestinationsPanel', () => {
  test('RedactionPage omits sticky PageHeader when embedded inside Settings', () => {
    const standalone = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RedactionPage />
      </MgUiProvider>,
    );
    const embedded = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <RedactionPage embedded />
      </MgUiProvider>,
    );
    expect(standalone).toContain('<h1');
    expect(embedded).not.toContain('<h1');
  });

  test('BotDestinationsPanel renders bot account and bound destination together', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <BotDestinationsPanel
          providers={[
            {
              id: 'bot-1',
              providerType: 'telegram',
              name: 'Ops TG Bot',
              enabled: true,
              config: { botUserId: '123456' },
              proxyMode: 'inherit',
              proxyUrl: null,
              hasSecret: true,
              createdAt: '2026-12-01T00:00:00.000Z',
              updatedAt: '2026-12-01T00:00:00.000Z',
            },
          ]}
          destinations={[
            {
              id: 'dest-1',
              alias: 'my-tg',
              displayName: '我的 Telegram',
              enabled: true,
              kind: 'destination',
              hasGroupTarget: false,
              status: 'active',
              bindingCount: 1,
              providers: ['telegram'],
              targets: [
                {
                  targetType: 'chat',
                  targetId: '999',
                  label: '私聊',
                  providerType: 'telegram',
                  providerAccountId: 'bot-1',
                  accountName: 'Ops TG Bot',
                  isGroup: false,
                },
              ],
            },
          ]}
          loading={false}
          busyDestId={null}
          testingDestId={null}
          onRefresh={async () => {}}
          onEditProvider={() => {}}
          onBindProvider={() => {}}
          onAddDestination={() => {}}
          onToggleDestEnabled={async () => {}}
          onTestDest={async () => {}}
          onRenameDest={() => {}}
          onDeleteDest={() => {}}
        />
      </MgUiProvider>,
    );
    expect(html).toContain('Ops TG Bot');
    expect(html).toContain('我的 Telegram');
    expect(html).toContain('绑定位置');
  });

  test('FormField renders role="group" without dangling label[for] when asGroup is true', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <FormField label="去重模式" asGroup>
          {() => <div data-testid="radio-group" />}
        </FormField>
      </MgUiProvider>,
    );
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-labelledby=');
    expect(html).not.toContain('<label');
  });
});
