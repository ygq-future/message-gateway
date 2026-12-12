import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MailAccount, MailProviderPreset } from './api';
import { App } from './App';
import { AccountsPage } from './pages/AccountsPage';
import { LogsPage } from './pages/LogsPage';
import { OverviewPage } from './pages/OverviewPage';
import { SettingsPage } from './pages/SettingsPage';
import {
  accountToForm,
  applyPresetToForm,
  buildUpdatePayload,
  emptyAccountForm,
  toggleFolder,
  validateAccountForm,
} from './presentation';

const SAMPLE_ACCOUNT: MailAccount = {
  id: 'acc-1',
  name: 'Work Mail',
  providerPreset: 'qq',
  emailAddress: 'work@qq.com',
  imapHost: 'imap.qq.com',
  imapPort: 993,
  imapSecure: true,
  username: 'work@qq.com',
  authType: 'password',
  hasSecret: true,
  hubSourceKey: 'mail-collector',
  folders: ['INBOX'],
  pollIntervalSeconds: 300,
  firstSyncPolicy: 'future_only',
  latestN: 10,
  bodyMaxChars: 8000,
  enabled: true,
  lastPolledAt: '2026-12-12T08:00:00.000Z',
  lastPollStatus: 'success',
  lastError: null,
  createdAt: '2026-12-01T08:00:00.000Z',
  updatedAt: '2026-12-12T08:00:00.000Z',
};

const QQ_PRESET: MailProviderPreset = {
  id: 'qq',
  label: 'QQ Mail',
  host: 'imap.qq.com',
  port: 993,
  secure: true,
  hint: 'Use an authorization code.',
};

const GMAIL_PRESET: MailProviderPreset = {
  id: 'gmail',
  label: 'Gmail (App Password)',
  host: 'imap.gmail.com',
  port: 993,
  secure: true,
  hint: 'Requires an app password.',
};

const SURFACES = [
  <App key="app" />,
  <OverviewPage key="overview" onNavigate={() => {}} />,
  <AccountsPage key="accounts" />,
  <LogsPage key="logs" />,
  <SettingsPage key="settings" />,
];

describe('Mail Collector Slice 10 Web UI contracts', () => {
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
    const zhTitles = ['邮件采集总览', '邮箱账号', '轮询与补推', '系统设置'];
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
    expect(enHtml).toContain('Mail Collector Overview');
    expect(enHtml).toContain('Ready');
  });

  it('auto-fills IMAP connection defaults from a provider preset', () => {
    const initial = emptyAccountForm();
    expect(initial.providerPreset).toBe('custom');
    expect(initial.imapHost).toBe('');

    const qq = applyPresetToForm(initial, QQ_PRESET);
    expect(qq.providerPreset).toBe('qq');
    expect(qq.imapHost).toBe('imap.qq.com');
    expect(qq.imapPort).toBe('993');
    expect(qq.imapSecure).toBe(true);

    const gmail = applyPresetToForm(qq, GMAIL_PRESET);
    expect(gmail.providerPreset).toBe('gmail');
    expect(gmail.imapHost).toBe('imap.gmail.com');
    expect(gmail.name).toBe(qq.name);
  });

  it('preserves the stored secret when the edit form leaves the password blank', () => {
    const form = accountToForm(SAMPLE_ACCOUNT);
    expect(form.password).toBe('');

    const blankPayload = buildUpdatePayload(form);
    expect('password' in blankPayload).toBe(false);
    expect(blankPayload.imapHost).toBe('imap.qq.com');

    const typedPayload = buildUpdatePayload({
      ...form,
      password: 'new-auth-code',
    });
    expect(typedPayload.password).toBe('new-auth-code');
  });

  it('validates connection fields and folder selection', () => {
    const form = emptyAccountForm();
    expect(validateAccountForm(form, { requirePassword: true })).toBe('required');

    const filled = {
      ...form,
      name: 'Work',
      emailAddress: 'work@qq.com',
      imapHost: 'imap.qq.com',
      username: 'work@qq.com',
      password: 'auth-code',
    };
    expect(validateAccountForm(filled, { requirePassword: true })).toBeNull();

    expect(validateAccountForm({ ...filled, imapPort: '70000' }, { requirePassword: true })).toBe(
      'invalidPort',
    );
    expect(validateAccountForm({ ...filled, folders: [] }, { requirePassword: true })).toBe(
      'noFolders',
    );

    expect(toggleFolder(['INBOX'], 'Archive', true)).toEqual(['INBOX', 'Archive']);
    expect(toggleFolder(['INBOX', 'Archive'], 'INBOX', false)).toEqual(['Archive']);
  });
});
