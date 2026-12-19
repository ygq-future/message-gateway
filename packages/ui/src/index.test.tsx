import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import * as UI from './index';

interface RouteRow {
  id: string;
  name: string;
}

describe('@mg/ui exports and SSR/accessibility contracts', () => {
  test('exports every required Slice 02 primitive and provider', () => {
    const expectedExports: Array<keyof typeof UI> = [
      'MgUiProvider',
      'ThemeProvider',
      'useTheme',
      'ThemeToggle',
      'I18nProvider',
      'useI18n',
      'LocaleToggle',
      'Button',
      'RadioGroup',
      'Input',
      'SecretInput',
      'Textarea',
      'Select',
      'Switch',
      'Checkbox',
      'FormField',
      'StickyFormActions',
      'Dialog',
      'Drawer',
      'DrawerDraftGuard',
      'useDrawerDraft',
      'useDrawerCloseGuard',
      'hasDirtyDrawerDrafts',
      'clearDrawerDrafts',
      'confirmDiscardDrawerDrafts',
      'ConfirmDialog',
      'Popover',
      'Tooltip',
      'TooltipProvider',
      'ToastProvider',
      'useToast',
      'Tabs',
      'StepWizard',
      'ResponsiveTable',
      'StatCard',
      'Badge',
      'CodeBlock',
      'DiffHighlight',
      'EmptyState',
      'Skeleton',
      'AppShell',
      'PageHeader',
      'LoginView',
      'FirstRunSetupView',
    ];

    for (const name of expectedExports) {
      expect(typeof UI[name]).not.toBe('undefined');
    }
  });
  test('session loading announces progress once and keeps the spinner decorative', () => {
    const html = renderToStaticMarkup(
      <UI.MgUiProvider defaultLocale="zh-CN">
        <UI.SessionLoader load={() => Promise.resolve(true)} onLoaded={() => {}} />
      </UI.MgUiProvider>,
    );
    expect(html.match(/role="status"/g)).toHaveLength(1);
    expect(html).toMatch(/role="status"[^>]*><svg[^>]*aria-hidden="true".*加载中…<\/span>/);
  });
  test('empty, loading and unavailable selections have visible localized feedback', () => {
    const html = renderToStaticMarkup(
      <UI.MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <UI.Select options={[]} emptyAction={{ label: '配置频道', onClick: () => {} }} />
        <UI.Select options={[]} loading />
        <UI.Select options={[]} loadError="连接失败" onRetry={() => {}} />
        <UI.Select options={[{ value: 'active', label: '当前频道' }]} value="removed" />
      </UI.MgUiProvider>,
    );
    for (const text of ['暂无可用选项', '配置频道', '加载中…', '连接失败', '重试', '已选项不可用'])
      expect(html).toContain(text);
    expect(html.match(/role="combobox"/g)).toHaveLength(1);
  });

  test('field shells highlight on focus instead of hover and radio group exposes radio semantics', () => {
    const html = renderToStaticMarkup(
      <UI.MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <UI.Input aria-label="Token" invalid />
        <UI.Textarea aria-label="Notes" />
        <UI.Select
          aria-label="Channel"
          value="all"
          onValueChange={() => {}}
          options={[{ value: 'all', label: '全部' }]}
        />
        <UI.RadioGroup
          aria-label="Mode"
          value="existing"
          onValueChange={() => {}}
          options={[
            { value: 'existing', label: '使用已有账号' },
            { value: 'create', label: '新建推送账号' },
          ]}
        />
      </UI.MgUiProvider>,
    );

    expect(html).toContain('mg-field');
    expect(html).toContain('data-invalid="true"');
    expect(html).not.toContain('hover:border-border-strong');
    expect(html).toContain('role="radiogroup"');
    expect(
      html.match(/role="radio"[^>]*aria-checked="true"|aria-checked="true"[^>]*role="radio"/g),
    ).toHaveLength(1);
    expect(html).toContain('type="radio"');
    expect(html).toContain('role="combobox"');
    expect(html).toContain('使用已有账号');
  });

  test('renders AppShell and core data/form primitives with landmarks and zero raw <select>', () => {
    const rows: RouteRow[] = [{ id: '1', name: 'OTP Fast Path' }];
    const html = renderToStaticMarkup(
      <UI.MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <UI.AppShell
          serviceName="Message Gateway"
          version="0.1.0"
          navItems={[{ id: 'overview', label: '总览', icon: null }]}
          activeNavId="overview"
          onSelectNav={() => {}}
        >
          <UI.PageHeader title="Webhook 中枢总览" />
          <UI.Select
            options={[
              { value: 'inherit', label: '继承全局' },
              { value: 'skip', label: '直通跳过' },
            ]}
            value="inherit"
            aria-label="AI Policy"
          />
          <UI.Switch checked label="全局 AI 总开关" />
          <UI.Checkbox checked label="启用脱敏规则" />
          <UI.DiffHighlight
            segments={[
              { text: '验证码 ', kind: 'plain' },
              { text: '{{OTP_a1b2c3}}', kind: 'redacted', tag: 'OTP' },
            ]}
          />
          <UI.ResponsiveTable<RouteRow>
            caption="Routes"
            columns={[
              {
                key: 'name',
                header: '规则',
                cell: (row) => row.name,
                mobilePrimary: true,
              },
            ]}
            rows={rows}
            getRowKey={(row) => row.id}
          />
        </UI.AppShell>
      </UI.MgUiProvider>,
    );

    expect(html).toContain('<main id="main-content"');
    expect(html).toContain('<header');
    expect(html).toContain('<nav');
    expect(html).toContain('Webhook 中枢总览');
    expect(html).toContain('{{OTP_a1b2c3}}');
    expect(html).toContain('OTP Fast Path');
    expect(html).not.toMatch(/<select[\s>]/i);
  });

  test('renders LoginView and FirstRunSetupView with accessible password fields', () => {
    const loginHtml = renderToStaticMarkup(
      <UI.MgUiProvider defaultLocale="en-US">
        <UI.LoginView serviceName="Chat Gateway" version="0.1.0" onSubmit={() => {}} />
      </UI.MgUiProvider>,
    );
    expect(loginHtml).toContain('Admin Sign In');
    expect(loginHtml).toMatch(/autocomplete="current-password"/i);

    const setupHtml = renderToStaticMarkup(
      <UI.MgUiProvider defaultLocale="zh-CN">
        <UI.FirstRunSetupView serviceName="Chat Gateway" version="0.1.0" onSubmit={() => {}} />
      </UI.MgUiProvider>,
    );
    expect(setupHtml).toContain('初始化管理员密码');
    expect(setupHtml).toMatch(/autocomplete="new-password"/i);
  });
});
