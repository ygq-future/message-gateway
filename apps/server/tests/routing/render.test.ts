import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import type { AiPatch } from '../../src/ai/types';
import { escapeMarkdown, formatPushTimestamp, renderRulePush } from '../../src/routing/render';
import { DEFAULT_MESSAGE_TEMPLATE } from '@mg/shared/contracts';
import { routingRuleInputSchema, type RoutingRule } from '../../src/routing/types';

const NOW_ISO = '2026-12-15T14:32:00.000Z';

function makeRule(overrides: Record<string, unknown> = {}): RoutingRule {
  const parsed = routingRuleInputSchema.parse({
    name: 'Mail route',
    targetChannelAlias: 'alerts',
    ...(overrides.aiPolicy === 'skip_fast_path' ? {} : { mode: 'ai_organize' }),
    ...overrides,
  });
  return {
    id: 'rule-1',
    version: 1,
    ...parsed,
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
  };
}

function makeEvent(overrides: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-mail-1',
    idempotencyKey: 'idem-mail-1',
    sourceType: 'email',
    sourceKey: 'mailbox-work',
    occurredAt: NOW_ISO,
    receivedAt: '2026-12-15T14:32:01.000Z',
    sender: { name: 'Example Bank', address: 'alerts@example.com' },
    title: 'Login verification',
    content: 'Your verification code is 654321',
    tags: [],
    metadata: { accountId: 'mailbox-work', accountName: '工作邮箱' },
    ...overrides,
  });
}

const patch: AiPatch = {
  shouldNotify: false,
  urgency: 'high',
  category: 'security',
  title: '新的设备登录',
  summary: '你的账户在一台新设备上完成了登录。',
  keyPoints: ['设备：Windows 电脑', '登录地点：日本东京'],
  actions: ['如果不是本人操作，请立即检查账户安全设置。'],
  reason: 'internal only',
  tags: ['安全'],
};

const renderOptions = { locale: 'zh-CN' as const };
const sourceSuffix = `· ${formatPushTimestamp(NOW_ISO)}`;

describe('routing preset renderer', () => {
  it('derives new rules as direct + original, ai_organize as smart, and legacy templates as custom', () => {
    const fresh = routingRuleInputSchema.parse({ name: 'Fresh', targetChannelAlias: 'alerts' });
    expect(fresh.mode).toBe('direct');
    expect(fresh.contentPreset).toBe('original');
    expect(fresh.messageTemplate).toBe(DEFAULT_MESSAGE_TEMPLATE);

    const organize = makeRule();
    expect(organize.mode).toBe('ai_organize');
    expect(organize.contentPreset).toBe('smart');

    const legacyTemplate = makeRule({ messageTemplate: '{{event.content}}' });
    expect(legacyTemplate.contentPreset).toBe('custom');

    const legacyFast = makeRule({ aiPolicy: 'skip_fast_path' });
    expect(legacyFast.mode).toBe('direct');
    expect(legacyFast.aiPolicy).toBe('skip_fast_path');
    // A direct rule gets no AI output, so its implicit preset is the original message.
    expect(legacyFast.contentPreset).toBe('original');
    expect(makeRule({ mode: 'ai_filter' }).contentPreset).toBe('smart');
  });

  it('renders the smart preset with urgency icon, structured AI fields and source metadata', () => {
    const event = makeEvent({ content: '你的账户刚刚在一台新设备上完成了登录。' });
    const rendered = renderRulePush(makeRule(), event, patch, renderOptions);

    expect(rendered.fallbackApplied).toBe(false);
    expect(rendered.urgency).toBe('high');
    expect(rendered.content).toContain('🟠 **重要 · 账号安全**');
    expect(rendered.content).toContain('### 新的设备登录');
    expect(rendered.content).toContain('你的账户在一台新设备上完成了登录。');
    expect(rendered.content).toContain('- 设备：Windows 电脑');
    expect(rendered.content).toContain('- 登录地点：日本东京');
    expect(rendered.content).toContain('**建议操作**');
    expect(rendered.content).toContain('- 如果不是本人操作，请立即检查账户安全设置。');
    expect(rendered.content).toContain('📧 发件人 · Example Bank (alerts@example.com)');
    expect(rendered.content).toContain(`📥 来源 · 工作邮箱 ${sourceSuffix}`);
    // `reason` is an audit-only field.
    expect(rendered.content).not.toContain('internal only');
    // The organizing preset keeps the original body out unless summary_original asks for it.
    expect(rendered.content).not.toContain('你的账户刚刚在一台新设备上完成了登录。');
  });

  it('shows actual recipient and sender for forwarded mail instead of the collecting source', () => {
    const event = makeEvent({
      sender: { name: 'Bank Alert', address: 'alert@bank.example' },
      metadata: {
        accountId: 'mailbox-aggregator',
        accountName: '聚合邮箱',
        accountAddress: 'aggregator@example.com',
        recipientName: 'Original Inbox',
        recipientAddress: 'original@example.com',
      },
    });
    const renderedZh = renderRulePush(makeRule(), event, patch, renderOptions);
    expect(renderedZh.content).toContain('📧 发件人 · Bank Alert (alert@bank.example)');
    expect(renderedZh.content).toContain(
      `📥 收件人 · Original Inbox (original@example.com) ${sourceSuffix}`,
    );
    expect(renderedZh.content).not.toContain('聚合邮箱');

    const renderedEn = renderRulePush(makeRule(), event, patch, {
      ...renderOptions,
      locale: 'en-US',
    });
    expect(renderedEn.content).toContain('📧 From · Bank Alert (alert@bank.example)');
    expect(renderedEn.content).toContain(
      `📥 To · Original Inbox (original@example.com) ${sourceSuffix}`,
    );
    expect(renderedEn.content).not.toContain('聚合邮箱');
  });

  it('falls back to accountAddress when recipient metadata is missing', () => {
    const event = makeEvent({
      metadata: {
        accountId: 'mailbox-work',
        accountName: '工作邮箱',
        accountAddress: 'work@example.com',
      },
    });
    const rendered = renderRulePush(makeRule(), event, patch, renderOptions);
    expect(rendered.content).toContain(`📥 收件人 · work@example.com ${sourceSuffix}`);
  });

  it('keeps the structured layout when short mail has no verification-code wording', () => {
    const event = makeEvent({ content: '订单 123456 已发货。' });
    const rendered = renderRulePush(makeRule(), event, patch, renderOptions);
    expect(rendered.otpCode).toBeUndefined();
    expect(rendered.content).not.toContain('`123456`');
    expect(rendered.content).toContain('### 新的设备登录');
  });

  it('renders a standalone canonical OTP code line for short verification-code mail', () => {
    const event = makeEvent({ content: '您的登录验证码为 654321，5 分钟内有效。' });
    const rendered = renderRulePush(
      makeRule(),
      event,
      { ...patch, urgency: 'normal' },
      renderOptions,
    );

    expect(rendered.otpCode).toBe('654321');
    expect(rendered.content).toContain('🔵 **普通 · 账号安全**');
    expect(rendered.content).toContain('\n\n`654321`\n\n');
    expect(rendered.content).toContain('📧 发件人 · Example Bank');
    expect(rendered.content.indexOf('`654321`')).toBeLessThan(
      rendered.content.indexOf('你的账户在一台新设备上完成了登录。'),
    );
  });

  it('highlights the restored code inline once alongside its expiry', () => {
    const rendered = renderRulePush(
      makeRule(),
      makeEvent(),
      { ...patch, category: 'verification', summary: '验证码 654321，5 分钟内有效。' },
      renderOptions,
    );
    expect(rendered.otpCode).toBe('654321');
    expect(rendered.content.match(/654321/g)).toHaveLength(1);
    expect(rendered.content).toContain('验证码 `654321`，5 分钟内有效。');
  });

  it('skips the compact OTP layout for long mail bodies', () => {
    const event = makeEvent({ content: `Your verification code is 654321 ${'x'.repeat(700)}` });
    const rendered = renderRulePush(makeRule(), event, patch, renderOptions);
    expect(rendered.otpCode).toBeUndefined();
    expect(rendered.content).not.toContain('`654321`');
    expect(rendered.content).toContain('- 设备：Windows 电脑');
  });

  it('renders summary + original and original presets with highlighted OTP code and source footer', () => {
    const summaryOriginal = renderRulePush(
      makeRule({ contentPreset: 'summary_original' }),
      makeEvent(),
      patch,
      renderOptions,
    );
    expect(summaryOriginal.otpCode).toBe('654321');
    expect(summaryOriginal.content).toContain('新的设备登录');
    expect(summaryOriginal.content).toContain('\n\n`654321`\n\n');
    expect(summaryOriginal.content).toContain('**原文**');
    expect(summaryOriginal.content).toContain('### Login verification');
    expect(summaryOriginal.content).toContain('Your verification code is 654321');
    expect(summaryOriginal.content).toContain('📧 发件人 · Example Bank');
    expect(summaryOriginal.content).toContain(`工作邮箱 ${sourceSuffix}`);

    const original = renderRulePush(
      makeRule({ contentPreset: 'original' }),
      makeEvent(),
      patch,
      renderOptions,
    );
    expect(original.otpCode).toBe('654321');
    expect(original.content.startsWith('### Login verification\n\n`654321`\n\n')).toBe(true);
    expect(original.content).toContain(`📥 来源 · 工作邮箱 ${sourceSuffix}`);
    expect(original.content).not.toContain('新的设备登录');
  });

  it('prominently isolates OTP code on forceOriginal fast-path pushes', () => {
    const rendered = renderRulePush(makeRule(), makeEvent(), undefined, {
      ...renderOptions,
      forceOriginal: true,
    });
    expect(rendered.otpCode).toBe('654321');
    expect(rendered.content.startsWith('### Login verification\n\n`654321`\n\n')).toBe(true);
    expect(rendered.content).toContain('Your verification code is 654321');
  });

  it('normalizes nbsp entities and strips accidental 4-space/tab indentation in original bodies', () => {
    const event = makeEvent({
      title: '转发：邮箱验证码',
      content: [
        '    原始邮件',
        '',
        '发件人: noreply@example.org',
        '',
        '\t您的验证码为&nbsp;609302，5&#160;分钟内有效。',
        '',
        '  - 嵌套列表保持缩进',
      ].join('\n'),
    });
    const rendered = renderRulePush(makeRule({ contentPreset: 'original' }), event, undefined, {
      ...renderOptions,
      forceOriginal: true,
    });
    expect(rendered.otpCode).toBe('609302');
    expect(rendered.content).toContain('\n\n`609302`\n\n');
    expect(rendered.content).toContain('\n\n原始邮件\n\n');
    expect(rendered.content).toContain('\n\n您的验证码为 609302，5 分钟内有效。\n\n');
    expect(rendered.content).not.toContain('&nbsp;');
    expect(rendered.content).not.toContain('&#160;');
    expect(rendered.content).toContain('\n\n  - 嵌套列表保持缩进\n\n');
  });

  it('does not corrupt OTP digits inside verified Markdown link URLs and emits a standalone code instead', () => {
    const verifyUrl = 'https://auth.example.org/verify/654321';
    const event = makeEvent({
      title: 'Verify sign in',
      content: `Your verification code is 654321.\n${verifyUrl}`,
    });
    const rendered = renderRulePush(
      makeRule(),
      event,
      { ...patch, title: 'Sign in verification', summary: `Verify link: ${verifyUrl}` },
      renderOptions,
    );
    expect(rendered.otpCode).toBe('654321');
    expect(rendered.content).toContain(`[确认验证 · auth.example.org](${verifyUrl})`);
    expect(rendered.content).toContain('\n\n`654321`\n\n');
  });

  it('falls back to the original message with its source when AI output is unavailable', () => {
    const rendered = renderRulePush(makeRule(), makeEvent(), undefined, {
      ...renderOptions,
      locale: 'en-US',
    });
    expect(rendered.fallbackApplied).toBe(true);
    expect(rendered.urgency).toBe('normal');
    expect(rendered.content).toContain('### Login verification');
    expect(rendered.content).toContain(`📥 Source · 工作邮箱 ${sourceSuffix}`);
  });

  it('forces the original message on AI failure fallback even with custom or smart presets', () => {
    const event = makeEvent({ content: 'Your verification code is 654321 and key sk-raw' });
    for (const rule of [
      makeRule({ contentPreset: 'custom', messageTemplate: 'Prefix {{ai.summary}}' }),
      makeRule({ contentPreset: 'smart' }),
    ]) {
      const rendered = renderRulePush(rule, event, undefined, {
        ...renderOptions,
        forceOriginal: true,
      });
      expect(rendered.fallbackApplied).toBe(true);
      expect(rendered.content).toContain('Your verification code is 654321 and key sk-raw');
      expect(rendered.content).not.toContain('Prefix');
      expect(rendered.content).not.toContain('{{OTP_');
      expect(rendered.content).not.toContain('{{SECRET_');
    }
  });

  it('keeps legacy custom templates byte-identical and localizes urgency labels', () => {
    const custom = renderRulePush(
      makeRule({ contentPreset: 'custom', messageTemplate: '{{event.title}}: {{ai.summary}}' }),
      makeEvent(),
      patch,
      renderOptions,
    );
    expect(custom.content).toBe('Login verification: 你的账户在一台新设备上完成了登录。');

    const englishSmart = renderRulePush(
      makeRule(),
      makeEvent(),
      { ...patch, urgency: 'critical' },
      { ...renderOptions, locale: 'en-US' },
    );
    expect(englishSmart.content).toContain('🔴 **Critical · security**');
    expect(englishSmart.content).toContain('**Suggested actions**');
    expect(englishSmart.content).toContain('📥 Source');
  });

  it('lets a rule push-locale override the global locale while inherit follows it', () => {
    const inherited = routingRuleInputSchema.parse({
      name: 'Inherited',
      targetChannelAlias: 'alerts',
      mode: 'ai_organize',
    });
    expect(inherited.pushLocale).toBe('inherit');

    const globalEnglish = renderRulePush(makeRule(), makeEvent(), patch, { locale: 'en-US' });
    expect(globalEnglish.content).toContain('🟠 **Important · security**');
    expect(globalEnglish.content).toContain('**Suggested actions**');
    expect(globalEnglish.content).toContain('📥 Source');

    const ruleEnglish = renderRulePush(makeRule({ pushLocale: 'en-US' }), makeEvent(), patch, {
      locale: 'zh-CN',
    });
    expect(ruleEnglish.content).toContain('🟠 **Important · security**');
    expect(ruleEnglish.content).toContain('**Suggested actions**');

    const ruleChinese = renderRulePush(makeRule({ pushLocale: 'zh-CN' }), makeEvent(), patch, {
      locale: 'en-US',
    });
    expect(ruleChinese.content).toContain('🟠 **重要 · 账号安全**');
    expect(ruleChinese.content).toContain('**建议操作**');
    expect(ruleChinese.content).toContain('📥 来源');
  });

  it('renders verified confirmation links as compact Markdown links while escaping unrelated and forged URLs', () => {
    const confirm = 'http://manager.example.org/account/confirm-email/abc:123:def/';
    const support = 'https://support.example.org/help';
    const event = makeEvent({
      title: 'Confirm your email',
      content: `Confirm email address:\n${confirm}\n\nSupport URL: ${support}`,
    });
    const rendered = renderRulePush(
      makeRule(),
      event,
      {
        ...patch,
        summary: `Please confirm your email address.\n${confirm}\n${support}\n${confirm}extra`,
        keyPoints: [`Open ${confirm}`],
      },
      renderOptions,
    );
    const expectedLink = `[确认验证 · manager.example.org](${confirm})`;
    expect(rendered.content).toContain(expectedLink);
    expect(rendered.content).toContain(`Open ${expectedLink}`);
    expect(rendered.content).not.toContain(`${confirm}extra`);
    expect(rendered.content).not.toContain(support);
    expect(rendered.content).toContain('https:\u200B//support.example.org/help');
    expect(rendered.content).toContain(
      'http:\u200B//manager.example.org/account/confirm-email/abc:123:def/extra',
    );

    const englishRendered = renderRulePush(
      makeRule({ pushLocale: 'en-US' }),
      event,
      { ...patch, summary: `Confirm:\n${confirm}` },
      renderOptions,
    );
    expect(englishRendered.content).toContain(
      `[Verify & confirm · manager.example.org](${confirm})`,
    );
  });

  it('renders non-confirmation verified source URLs in smart preset as Markdown links while still escaping forged and footer URLs', () => {
    const issueUrl =
      'https://github.com/org/repo/issues/16?email_source=notifications_list_subscription&notification_id=%2Forg%2Frepo%2Fissues%2F16';
    const forgedUrl = 'https://evil.example/issues/16';
    const unsubscribeUrl = 'https://github.com/notifications/unsubscribe-auth/ABC123';
    const event = makeEvent({
      title: '[org/repo] Issue #16',
      content: `View it on GitHub:\n${issueUrl}\n\n${unsubscribeUrl}`,
    });
    const rendered = renderRulePush(
      makeRule(),
      event,
      {
        ...patch,
        summary: `查看问题：${issueUrl}\n退订：${unsubscribeUrl}\n伪造：${forgedUrl}`,
      },
      renderOptions,
    );
    expect(rendered.content).toContain(`[Issue \\#16 · github.com](${issueUrl})`);
    expect(rendered.content).not.toContain(`[打开链接 · github.com](${unsubscribeUrl})`);
    expect(rendered.content).not.toContain(`[Issue \\#16 · github.com](${unsubscribeUrl})`);
    expect(rendered.content).toContain(
      'https:\u200B//github.com/notifications/unsubscribe-auth/ABC123',
    );
    expect(rendered.content).toContain('https:\u200B//evil.example/issues/16');
  });

  it('percent-encodes parentheses in Markdown link destinations for confirmation URLs', () => {
    const confirm = 'https://auth.example.org/account/confirm-email/token(v1)?next=home';
    const event = makeEvent({
      title: 'Verify account',
      content: `Confirm your account:\n${confirm}`,
    });
    const rendered = renderRulePush(
      makeRule(),
      event,
      { ...patch, summary: `Click ${confirm}` },
      renderOptions,
    );
    expect(rendered.content).toContain(
      '[确认验证 · auth.example.org](https://auth.example.org/account/confirm-email/token%28v1%29?next=home)',
    );
  });

  it('folds long bare URLs in original and summary_original bodies while keeping short and existing links', () => {
    const shortUrl = 'https://status.example.org/ok';
    const longUrl =
      'https://en.wikipedia.org/wiki/Uniform_Resource_Identifier_(example_syntax_section)';
    const longSupportUrl =
      'https://support.example.org/help/articles/1234567890-how-to-check-account-status';
    const existingMdUrl =
      'https://docs.example.org/guides/very-long-existing-markdown-link-target-path-12345';
    const event = makeEvent({
      content: [
        `Short: ${shortUrl}`,
        `Read (see ${longUrl}).`,
        `Verify first. Support: ${longSupportUrl}`,
        `Existing: [docs](${existingMdUrl})`,
      ].join('\n'),
    });
    const rendered = renderRulePush(
      makeRule({ contentPreset: 'original' }),
      event,
      undefined,
      renderOptions,
    );
    expect(rendered.content).toContain(`Short: ${shortUrl}`);
    expect(rendered.content).toContain(
      'Read (see [打开链接 · en.wikipedia.org](https://en.wikipedia.org/wiki/Uniform_Resource_Identifier_%28example_syntax_section%29)).',
    );
    expect(rendered.content).toContain(
      `Verify first. Support: [打开链接 · support.example.org](${longSupportUrl})`,
    );
    expect(rendered.content).toContain(`Existing: [docs](${existingMdUrl})`);

    const combined = renderRulePush(
      makeRule({ contentPreset: 'summary_original' }),
      event,
      patch,
      renderOptions,
    );
    expect(combined.content).toContain(`[打开链接 · support.example.org](${longSupportUrl})`);
  });

  it('escapes untrusted AI and sender text so no deceptive link can be forged', () => {
    const rendered = renderRulePush(
      makeRule(),
      makeEvent({ sender: { name: '[Verify](http://evil.example)', address: 'a@b.test' } }),
      {
        ...patch,
        summary: 'Click [here](http://evil.example) or http://evil.example now',
        keyPoints: ['**bold** www.evil.example'],
      },
      renderOptions,
    );
    expect(rendered.content).not.toContain('[here](http://evil.example)');
    expect(rendered.content).not.toContain('[Verify](http://evil.example)');
    expect(rendered.content).toContain('\\[here\\](http:​//evil.example)');
    expect(rendered.content).not.toContain('**bold**');
    expect(escapeMarkdown('[x](https://a.b)')).toBe('\\[x\\](https:​//a.b)');
  });

  it('delivers the outbound push verbatim without a second masking pass', () => {
    const rendered = renderRulePush(makeRule({ contentPreset: 'original' }), makeEvent(), patch, {
      locale: 'zh-CN',
    });
    expect(rendered.content).toContain('Your verification code is 654321');
    expect(rendered.content).not.toContain('{{OTP_');
  });

  it('formats push timestamps in the operator timezone', () => {
    expect(formatPushTimestamp('2026-12-15T14:32:59.000Z', 'Asia/Shanghai')).toBe(
      '2026-12-15 22:32',
    );
    expect(formatPushTimestamp('2026-12-15T14:32:59.000Z', 'UTC')).toBe('2026-12-15 14:32');
    expect(formatPushTimestamp('not-a-date', 'UTC')).toBe('not-a-date');
  });

  it('cleans bracketed image URLs, duplicate links, and duplicate mailto addresses in original bodies', () => {
    const longResetUrl =
      'https://auth.meta.com/forgot_password/?cuid=AYgLongTrackingToken1234567890abcdef';
    const event = makeEvent({
      title: '你刚刚是否通过新设备登录了？',
      content: [
        '[https://facebook.com/images/brand_portal/meta_logo.png]',
        '',
        '[https://static.xx.fbcdn.net/rsrc.php/v4/yv/r/Ex0lzmRjS_r.png]2026年12月24日 09:42[https://static.xx.fbcdn.net/rsrc.php/v4/y2/r/C2IGCycx6ft.png]HONG KONG 香港附近[https://static.xx.fbcdn.net/rsrc.php/v4/yS/r/R6WdQUvFKSB.png]Chrome, Windows',
        '',
        '这不是我 [https://auth.meta.com/forgot_password/]',
        '',
        '[https://auth.meta.com/forgot_password/]',
        '',
        '这封邮件已按你的请求发送到 user@example.com [user@example.com]。',
        '',
        `[${longResetUrl}]`,
      ].join('\n'),
    });

    const rendered = renderRulePush(makeRule({ contentPreset: 'original' }), event, undefined, {
      ...renderOptions,
      forceOriginal: true,
    });
    expect(rendered.content).not.toContain('.png');
    expect(rendered.content).not.toContain('meta_logo');
    expect(rendered.content).toContain('2026年12月24日 09:42\nHONG KONG 香港附近\nChrome, Windows');
    expect(rendered.content).toContain('[这不是我](https://auth.meta.com/forgot_password/)');
    expect(rendered.content.match(/https:\/\/auth\.meta\.com\/forgot_password\/\)/g)).toHaveLength(
      1,
    );
    expect(rendered.content).toContain('这封邮件已按你的请求发送到 user@example.com。');
    expect(rendered.content).not.toContain('[user@example.com]');
    expect(rendered.content).toContain(`[重置密码 · auth.meta.com](${longResetUrl})`);
    expect(rendered.content).not.toContain('[[');
  });

  it('preserves verified Markdown labels and reuses source anchor labels in smart summaries', () => {
    const issueUrl = 'https://github.com/ygq-future/cpa-workbuddy/issues/20';
    const imageUrl = 'https://github.com/user-attachments/assets/abc-123';
    const unsubUrl = 'https://github.com/notifications/unsubscribe-auth/TOKEN123';
    const event = makeEvent({
      title: '[ygq-future/cpa-workbuddy] Issue #20',
      content: [
        `Hollow288 created an issue ([ygq-future/cpa-workbuddy#20](${issueUrl}))`,
        `[Image: image (view on web)](${imageUrl})`,
        `[unsubscribe](${unsubUrl})`,
      ].join('\n'),
    });

    const withAiMarkdown = renderRulePush(
      makeRule(),
      event,
      {
        ...patch,
        category: 'development',
        urgency: 'normal',
        summary: `查看 [Issue #20](${issueUrl}) 与 [伪造](https://evil.example/phish)`,
        keyPoints: [`截图：${imageUrl}`, `退订：[点此](${unsubUrl})`],
      },
      renderOptions,
    );
    expect(withAiMarkdown.content).toContain(`[Issue \\#20](${issueUrl})`);
    expect(withAiMarkdown.content).toContain(`[Image: image (view on web)](${imageUrl})`);
    expect(withAiMarkdown.content).not.toContain('[伪造](https://evil.example/phish)');
    expect(withAiMarkdown.content).toContain('\\[伪造\\](https:\u200B//evil.example/phish)');
    expect(withAiMarkdown.content).not.toContain(`[点此](${unsubUrl})`);

    const withRescuedBareUrls = renderRulePush(
      makeRule(),
      event,
      {
        ...patch,
        category: 'development',
        urgency: 'normal',
        summary: `GitHub Issue #20 反馈：搜索框触发自动填充。\n${issueUrl}\n${imageUrl}`,
        keyPoints: [],
        actions: [],
      },
      renderOptions,
    );
    expect(withRescuedBareUrls.content).toContain(`[ygq-future/cpa-workbuddy\\#20](${issueUrl})`);
    expect(withRescuedBareUrls.content).toContain(`[Image: image (view on web)](${imageUrl})`);
  });

  it('labels PR/Issue URLs accurately without misclassifying prose mentioning login or verification', () => {
    const prUrl = 'https://github.com/ygq-future/cpa-workbuddy/pull/21';
    const genericUrl = 'https://example.org/docs/autofill-report';
    const event = makeEvent({
      title: '[ygq-future/cpa-workbuddy] PR #21',
      content: `Pull request: ${prUrl}\nReport: ${genericUrl}`,
    });

    const rendered = renderRulePush(
      makeRule(),
      event,
      {
        ...patch,
        category: 'development',
        urgency: 'low',
        summary: `PR #21 修复账号搜索框被浏览器自动填入保存的登录信息的问题，并已在生产 CPA 页面验证未发现异常。 ${prUrl}\n详见报告：${genericUrl}`,
        keyPoints: [],
        actions: [],
      },
      renderOptions,
    );

    expect(rendered.content).toContain(`[PR \\#21 · github.com](${prUrl})`);
    expect(rendered.content).not.toContain('登录链接');
    expect(rendered.content).not.toContain('确认验证');
    expect(rendered.content).toContain(`[打开链接 · example.org](${genericUrl})`);
  });

  it('renders localized attachment summaries with Markdown escaping and omits them when empty', () => {
    const withAttachments = makeEvent({
      metadata: {
        accountId: 'mailbox-work',
        accountName: '工作邮箱',
        attachmentCount: 4,
        attachments: [
          { filename: '发票_[5月].pdf', contentType: 'application/pdf', size: 327_680 },
          { filename: '明细.xlsx', contentType: 'application/vnd.ms-excel', size: 1_258_291 },
          { filename: 'note.txt', contentType: 'text/plain', size: 512 },
          { filename: 'extra.zip', contentType: 'application/zip', size: 2_097_152 },
        ],
      },
    });

    const zh = renderRulePush(makeRule({ contentPreset: 'original' }), withAttachments, undefined, {
      locale: 'zh-CN',
    });
    expect(zh.content).toContain(
      '📎 附件 (4) · 发票\\_\\[5月\\].pdf (320 KB)、明细.xlsx (1.2 MB)、note.txt (512 B) 等 4 个',
    );

    const en = renderRulePush(
      makeRule({ contentPreset: 'original', pushLocale: 'en-US' }),
      withAttachments,
      undefined,
      { locale: 'en-US' },
    );
    expect(en.content).toContain(
      '📎 Attachments (4) · 发票\\_\\[5月\\].pdf (320 KB), 明细.xlsx (1.2 MB), note.txt (512 B) (+1 more)',
    );

    const partialNamed = makeEvent({
      metadata: {
        accountId: 'mailbox-work',
        attachmentCount: 4,
        attachments: [{ filename: 'only-named.pdf', contentType: 'application/pdf', size: 1024 }],
      },
    });
    const partialEn = renderRulePush(
      makeRule({ contentPreset: 'original', pushLocale: 'en-US' }),
      partialNamed,
      undefined,
      { locale: 'en-US' },
    );
    expect(partialEn.content).toContain('📎 Attachments (4) · only-named.pdf (1 KB) (+3 more)');

    const threeWithOneNamed = makeEvent({
      metadata: {
        accountId: 'mailbox-work',
        attachmentCount: 3,
        attachments: [{ filename: 'one.pdf', contentType: 'application/pdf', size: 2048 }],
      },
    });
    const threeEn = renderRulePush(
      makeRule({ contentPreset: 'original', pushLocale: 'en-US' }),
      threeWithOneNamed,
      undefined,
      { locale: 'en-US' },
    );
    expect(threeEn.content).toContain('📎 Attachments (3) · one.pdf (2 KB) (+2 more)');

    const noAttachments = renderRulePush(
      makeRule({ contentPreset: 'original' }),
      makeEvent(),
      undefined,
      { locale: 'zh-CN' },
    );
    expect(noAttachments.content).not.toContain('📎');
  });
});
