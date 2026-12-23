import type { MailAccount, MailProviderPreset, OutboxEntry } from '@mg/shared/contracts';
import { HubApiError } from '../src/api';
import { MAIL_ACCOUNT_DEFAULTS } from '@mg/shared/defaults';
import { describe, expect, it } from 'bun:test';
import { createTranslator, drawerDraftsEqual, MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { MonitoringBadge } from '../src/features/mail/AccountDrawerSections';
import { planAccountFormInit } from '../src/shared/mail-presentation';
import { LogsPage } from '../src/features/mail/LogsPage';
import {
  accountToForm,
  applyEmailToForm,
  applyPresetToForm,
  buildCreatePayload,
  buildUpdatePayload,
  emptyAccountForm,
  hubStatusLabel,
  hubStatusReasonText,
  hubStatusTone,
  imapFailureText,
  inferPresetFromEmail,
  isValidProxyUrl,
  localizedImapError,
  redactProxyUrlCredentials,
  summarizeOutboxSelection,
  toggleFolder,
  validateAccountForm,
} from '../src/shared/mail-presentation';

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
  folders: ['INBOX'],
  pollIntervalSeconds: 300,
  firstSyncPolicy: 'future_only',
  latestN: 10,
  bodyMaxChars: 8000,
  enabled: true,
  proxyMode: 'inherit',
  proxyUrl: null,
  lastPolledAt: '2026-12-12T08:00:00.000Z',
  lastPollStatus: 'success',
  lastError: null,
  lastErrorCode: null,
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

const SURFACES = [<LogsPage key="logs" />];

describe('Mail management', () => {
  it('prefills the new-account form with values the form validation accepts', () => {
    const form = emptyAccountForm();
    expect(form.providerPreset).toBe(MAIL_ACCOUNT_DEFAULTS.providerPreset);
    expect(form.imapPort).toBe(String(MAIL_ACCOUNT_DEFAULTS.imapPort));
    expect(form.imapSecure).toBe(MAIL_ACCOUNT_DEFAULTS.imapSecure);
    expect(form.proxyMode).toBe(MAIL_ACCOUNT_DEFAULTS.proxyMode);
    expect(form.folders).toEqual([...MAIL_ACCOUNT_DEFAULTS.folders]);
    expect(form.pollIntervalSeconds).toBe(String(MAIL_ACCOUNT_DEFAULTS.pollIntervalSeconds));
    expect(form.firstSyncPolicy).toBe(MAIL_ACCOUNT_DEFAULTS.firstSyncPolicy);
    expect(form.latestN).toBe(String(MAIL_ACCOUNT_DEFAULTS.latestN));
    expect(form.bodyMaxChars).toBe(String(MAIL_ACCOUNT_DEFAULTS.bodyMaxChars));
    expect(form.enabled).toBe(MAIL_ACCOUNT_DEFAULTS.enabled);

    expect(
      validateAccountForm(
        {
          ...form,
          emailAddress: 'operator@example.com',
          imapHost: 'imap.example.com',
          password: 'secret',
        },
        { requirePassword: true },
      ),
    ).toBeNull();
  });

  it('initializes edit forms once under StrictMode and keeps untouched forms clean', () => {
    const baseline = accountToForm(SAMPLE_ACCOUNT);
    const draftKey = `collector:account:${SAMPLE_ACCOUNT.id}`;
    const first = planAccountFormInit({
      applied: null,
      draftKey,
      baseline,
      form: emptyAccountForm(),
      restored: undefined,
    });
    expect(first?.nextForm).toEqual(baseline);
    expect(drawerDraftsEqual(first?.nextForm, baseline)).toBe(true);
    // StrictMode's second setup run sees the applied record and must not cancel initialization.
    expect(
      planAccountFormInit({
        applied: first?.applied ?? null,
        draftKey,
        baseline,
        form: emptyAccountForm(),
        restored: undefined,
      }),
    ).toBeNull();

    const edited = { ...first!.nextForm, name: 'Edited by user' };
    expect(
      planAccountFormInit({
        applied: first!.applied,
        draftKey,
        baseline: { ...baseline, name: 'Server refresh' },
        form: edited,
        restored: undefined,
      }),
    ).toBeNull();

    const refreshed = planAccountFormInit({
      applied: first!.applied,
      draftKey,
      baseline: { ...baseline, name: 'Server refresh' },
      form: first!.nextForm,
      restored: undefined,
    });
    expect(refreshed?.nextForm.name).toBe('Server refresh');

    const restored = { ...baseline, name: 'Retained draft' };
    const reopened = planAccountFormInit({
      applied: null,
      draftKey,
      baseline,
      form: emptyAccountForm(),
      restored,
    });
    expect(reopened?.nextForm).toEqual(restored);
  });

  it('shows active folder coverage and localized non-IDLE states as text', () => {
    const zh = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <MonitoringBadge status={{ mode: 'idle', folders: ['INBOX'], total: 1 }} />
        <MonitoringBadge status={{ mode: 'idle', folders: ['INBOX', 'Work'], total: 4 }} />
        <MonitoringBadge status={{ mode: 'reconnecting' }} />
        <MonitoringBadge status={{ mode: 'polling' }} />
      </MgUiProvider>,
    );
    expect(zh).toContain('IDLE 监听中');
    expect(zh).toContain('IDLE 2/4');
    expect(zh).toContain('INBOX, Work');
    expect(zh).toContain('等待重连');
    expect(zh).toContain('定时轮询');
    const en = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="dark">
        <MonitoringBadge status="disabled" />
        <MonitoringBadge status="unavailable" />
        <MonitoringBadge status={{ mode: 'connecting' }} />
      </MgUiProvider>,
    );
    expect(en).toContain('Disabled');
    expect(en).toContain('Status unavailable');
    expect(en).toContain('Connecting');
    expect(en).not.toContain('IDLE');
  });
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

  it('scopes mailbox sync to poll history', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <LogsPage />
      </MgUiProvider>,
    );
    expect(html).toContain('邮箱同步');
    expect(html).not.toContain('邮件入队');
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

  it('derives advanced fields from the email and preserves hand-edited values', () => {
    const base = applyPresetToForm(emptyAccountForm(), GMAIL_PRESET);
    const emailed = applyEmailToForm(base, 'a@gmail.com');
    expect(emailed.name).toBe('a@gmail.com');
    expect(emailed.username).toBe('a@gmail.com');

    const edited = applyEmailToForm(
      { ...emailed, name: 'Work Mailbox', username: 'login-name' },
      '{{EMAIL_4aqggx7g}}',
    );
    expect(edited.emailAddress).toBe('{{EMAIL_4aqggx7g}}');
    expect(edited.name).toBe('Work Mailbox');
    expect(edited.username).toBe('login-name');

    const derivedAgain = applyEmailToForm(
      { ...emailed, name: '', username: 'a@gmail.com' },
      '{{EMAIL_4aqggx7g}}',
    );
    expect(derivedAgain.name).toBe('{{EMAIL_4aqggx7g}}');
    expect(derivedAgain.username).toBe('{{EMAIL_4aqggx7g}}');
  });

  it('infers the provider preset from consumer email domains', () => {
    expect(inferPresetFromEmail(`user${'@'}gmail.com`)).toBe('gmail');
    expect(inferPresetFromEmail(`user${'@'}qq.com`)).toBe('qq');
    expect(inferPresetFromEmail(`user${'@'}163.com`)).toBe('mail_163');
    expect(inferPresetFromEmail(`user${'@'}icloud.com`)).toBe('icloud');
    expect(inferPresetFromEmail(`user${'@'}outlook.com`)).toBe('outlook');
    expect(inferPresetFromEmail(`user${'@'}corp.example`)).toBeNull();
    expect(inferPresetFromEmail('')).toBeNull();
  });

  it('switches to the inferred preset but keeps a hand-edited server', () => {
    const presets = [QQ_PRESET, GMAIL_PRESET];
    const qq = applyPresetToForm(emptyAccountForm(), QQ_PRESET);
    const inferred = applyEmailToForm(qq, `user${'@'}gmail.com`, presets);
    expect(inferred.providerPreset).toBe('gmail');
    expect(inferred.imapHost).toBe('imap.gmail.com');

    const custom = { ...qq, providerPreset: 'custom' as const, imapHost: 'imap.internal.example' };
    const preserved = applyEmailToForm(custom, `user${'@'}gmail.com`, presets);
    expect(preserved.providerPreset).toBe('custom');
    expect(preserved.imapHost).toBe('imap.internal.example');
  });

  it('builds an email-only Gmail payload and strips app password whitespace', () => {
    const form = applyEmailToForm(
      applyPresetToForm(emptyAccountForm(), GMAIL_PRESET),
      'a@gmail.com',
    );
    const payload = buildCreatePayload({
      ...form,
      name: '',
      username: '',
      password: 'abcd efgh ijkl mnop',
    });
    expect(payload).toMatchObject({
      name: 'a@gmail.com',
      username: 'a@gmail.com',
      imapHost: 'imap.gmail.com',
      password: 'abcdefghijklmnop',
    });
    expect(
      validateAccountForm({ ...form, password: 'abcd efgh ijkl mnop' }, { requirePassword: true }),
    ).toBeNull();

    const custom = {
      ...form,
      providerPreset: 'custom' as const,
      imapHost: 'imap.example.com',
      password: ' pass word ',
    };
    expect(buildCreatePayload(custom).password).toBe('pass word');

    const updated = buildUpdatePayload({
      ...form,
      password: 'wxyz abcd efgh ijkl',
    });
    expect(updated.password).toBe('wxyzabcdefghijkl');
  });

  it('keeps name and username optional on the streamlined form', () => {
    const form = {
      ...applyPresetToForm(emptyAccountForm(), GMAIL_PRESET),
      emailAddress: 'a@gmail.com',
      password: 'abcd efgh ijkl mnop',
    };
    expect(validateAccountForm(form, { requirePassword: true })).toBeNull();
    expect(validateAccountForm({ ...form, password: '   ' }, { requirePassword: true })).toBe(
      'required',
    );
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

  it('builds proxy payloads and localizes timeout failures in both locales', () => {
    const base = {
      ...applyPresetToForm(emptyAccountForm(), QQ_PRESET),
      emailAddress: 'work@qq.com',
      password: 'auth-code',
    };

    expect(buildCreatePayload(base)).toMatchObject({ proxyMode: 'inherit', proxyUrl: null });
    expect(
      buildCreatePayload({ ...base, proxyMode: 'direct', proxyUrl: 'http://ignored:1' }).proxyUrl,
    ).toBeNull();
    expect(
      buildCreatePayload({
        ...base,
        proxyMode: 'custom',
        proxyUrl: ' http://127.0.0.1:7890 ',
      }).proxyUrl,
    ).toBe('http://127.0.0.1:7890');
    expect(
      validateAccountForm(
        { ...base, proxyMode: 'custom', proxyUrl: 'socks5://127.0.0.1:1080' },
        { requirePassword: true },
      ),
    ).toBe('invalidProxyUrl');
    expect(isValidProxyUrl('https://proxy.example:8443')).toBe(true);
    expect(isValidProxyUrl('socks5://proxy:1080')).toBe(false);
    expect(redactProxyUrlCredentials('http://user:pass@proxy:8080')).toBe('http://***@proxy:8080');

    const timeout = new HubApiError(
      'Failed to establish connection in required time',
      502,
      undefined,
      'timeout',
    );
    expect(imapFailureText(createTranslator('zh-CN'), timeout)).toBe(
      '连接超时，请检查网络、代理或防火墙设置。',
    );
    expect(imapFailureText(createTranslator('en-US'), timeout)).toBe(
      'Connection timed out. Check the network, proxy, or firewall settings.',
    );
    expect(imapFailureText(createTranslator('en-US'), new Error('boom'))).toBe('boom');
    expect(localizedImapError(createTranslator('zh-CN'), 'timeout', 'raw timeout')).toBe(
      '连接超时，请检查网络、代理或防火墙设置。',
    );
    expect(localizedImapError(createTranslator('en-US'), null, 'raw timeout')).toBe('raw timeout');
  });

  it('selects the filtered page and counts only eligible outbox actions', () => {
    const entry = (overrides: Partial<OutboxEntry> & { id: string }): OutboxEntry => ({
      eventId: `evt-${overrides.id}`,
      idempotencyKey: `idem-${overrides.id}`,
      sourceKey: 'mail-collector',
      status: 'delivered',
      attemptCount: 1,
      maxAttemptCount: 10,
      nextAttemptAt: 0,
      lastError: null,
      lastStatusCode: 200,
      createdAt: '2026-12-12T08:00:00.000Z',
      updatedAt: '2026-12-12T08:00:00.000Z',
      deliveredAt: '2026-12-12T08:00:01.000Z',
      hubStatus: 'dispatched',
      hubStatusReason: null,
      hubUpdatedAt: '2026-12-12T08:00:02.000Z',
      hubAttempt: 1,
      retryable: false,
      retryMode: null,
      pendingPhase: null,
      purgeable: true,
      ...overrides,
    });

    const entries: OutboxEntry[] = [
      entry({
        id: 'pending',
        status: 'pending',
        deliveredAt: null,
        retryable: true,
        retryMode: 'immediate',
        pendingPhase: 'retry',
        purgeable: true,
      }),
      entry({ id: 'accepted', retryable: false, purgeable: true }),
      entry({
        id: 'partial',
        hubStatus: 'partial',
        hubStatusReason: 'one route failed',
        retryable: true,
        retryMode: 'replay',
        purgeable: true,
      }),
      entry({
        id: 'failed',
        status: 'failed',
        hubStatus: 'failed',
        retryable: true,
        retryMode: 'replay',
        purgeable: true,
      }),
      entry({
        id: 'inflight',
        status: 'processing',
        deliveredAt: null,
        retryable: false,
        purgeable: false,
      }),
    ];

    const all = summarizeOutboxSelection(entries, new Set(entries.map((item) => item.id)));
    expect(all).toEqual({
      selectedIds: ['pending', 'accepted', 'partial', 'failed', 'inflight'],
      retryableIds: ['pending', 'partial', 'failed'],
      purgeableIds: ['pending', 'accepted', 'partial', 'failed'],
      allSelected: true,
      someSelected: false,
    });

    const mixed = summarizeOutboxSelection(
      entries,
      new Set(['pending', 'accepted', 'partial', 'stale-row']),
    );
    expect(mixed.selectedIds).toEqual(['pending', 'accepted', 'partial']);
    expect(mixed.retryableIds).toEqual(['pending', 'partial']);
    expect(mixed.purgeableIds).toEqual(['pending', 'accepted', 'partial']);
    expect(mixed.allSelected).toBe(false);
    expect(mixed.someSelected).toBe(true);

    const none = summarizeOutboxSelection(entries, new Set());
    expect(none.allSelected).toBe(false);
    expect(none.someSelected).toBe(false);
    expect(none.retryableIds).toEqual([]);

    expect(hubStatusTone('dispatched')).toBe('success');
    expect(hubStatusTone('partial')).toBe('warning');
    expect(hubStatusTone('failed')).toBe('danger');
    expect(hubStatusTone('suppressed')).toBe('neutral');
    expect(hubStatusTone('processing')).toBe('neutral');
    expect(hubStatusTone(null)).toBe('neutral');
  });

  it('localizes the Hub AI filter reasons and keeps any other reason verbatim', () => {
    const tZh = createTranslator('zh-CN');
    const tEn = createTranslator('en-US');
    expect(hubStatusReasonText(tZh, 'ai_urgency_filtered')).toBe('AI 判断紧急程度未达门槛');
    expect(hubStatusReasonText(tEn, 'ai_urgency_filtered')).toBe(
      'AI judged the urgency below the threshold',
    );
    expect(hubStatusReasonText(tZh, 'ai_category_filtered')).toBe('AI 判断分类不在通知范围');
    expect(hubStatusReasonText(tEn, 'ai_category_filtered')).toBe(
      'AI judged the category out of notification scope',
    );
    expect(hubStatusReasonText(tZh, 'ai_should_notify_false')).toBe('AI 判断无需通知');
    expect(hubStatusReasonText(tZh, 'ignored_topic')).toBe('AI 判定命中忽略主题');
    expect(hubStatusReasonText(tEn, 'ai_should_notify_false')).toBe(
      'AI judged no notification was needed',
    );
    expect(hubStatusReasonText(tZh, 'gateway down')).toBe('gateway down');
    expect(hubStatusReasonText(tZh, null)).toBeNull();
    expect(hubStatusReasonText(tZh, 'source_notifications_paused')).toBe(
      '该来源已暂停通知（仅保留采集）',
    );
    expect(hubStatusReasonText(tZh, 'no_routing_rule_matched')).toBe('没有任何通知规则命中');
    expect(hubStatusReasonText(tZh, 'ai_condition_filtered')).toBe('AI 结果不符合规则条件');
  });

  it('labels Hub receipts with the refined filter reason instead of a generic ignored badge', () => {
    const tZh = createTranslator('zh-CN');
    const tEn = createTranslator('en-US');
    expect(hubStatusLabel(tZh, 'suppressed', 'ai_should_notify_false')).toBe('AI 判定无需通知');
    expect(hubStatusLabel(tZh, 'suppressed', 'ai_urgency_filtered')).toBe('紧急度不足');
    expect(hubStatusLabel(tZh, 'suppressed', 'ai_category_filtered')).toBe('分类被过滤');
    expect(hubStatusLabel(tZh, 'suppressed', 'ai_condition_filtered')).toBe('AI 条件不匹配');
    expect(hubStatusLabel(tZh, 'suppressed', 'ignored_topic')).toBe('命中忽略主题');
    expect(hubStatusLabel(tZh, 'suppressed', 'source_notifications_paused')).toBe('来源已暂停');
    expect(hubStatusLabel(tEn, 'suppressed', 'ai_should_notify_false')).toBe('AI: no notify');
    expect(hubStatusLabel(tZh, 'suppressed', 'gateway down')).toBe('已忽略');
    expect(hubStatusLabel(tZh, 'dispatched', null)).toBe('已派发');
    expect(hubStatusLabel(tZh, null, null)).toBe('未接收');
  });
});
