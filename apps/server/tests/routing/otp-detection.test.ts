import { describe, expect, it } from 'bun:test';
import {
  detectTrustedOtpCode,
  triageLocalEvent,
  TRUSTED_OTP_MAX_CONTENT_CHARS,
} from '../../src/routing/otp-detection';

describe('high-trust Layer 0 OTP detection', () => {
  it('detects explicit Chinese and English OTP messages across forward, blank-line, and reversed layouts', () => {
    const cases: Array<{ title: string; content: string; expected: string }> = [
      {
        title: '登录验证',
        content: '您的登录验证码为 654321，5 分钟内有效，请勿泄露给他人。',
        expected: '654321',
      },
      {
        title: '安全校验',
        content: '您正在绑定新设备，请输入以下动态码：\n\n482913\n\n如非本人操作请忽略。',
        expected: '482913',
      },
      {
        title: 'Sign in to Acme',
        content: '847291 is your verification code. It expires in 10 minutes.',
        expected: '847291',
      },
      {
        title: '登录验证',
        content: '903112 是您的验证码，请在 5 分钟内输入。',
        expected: '903112',
      },
      {
        title: 'Your OTP: 7744',
        content: 'Use this passcode to continue signing in.',
        expected: '7744',
      },
      {
        title: '交易验证提醒',
        content: '您正在进行支付操作，短信验证码: 551209，请勿告知他人。',
        expected: '551209',
      },
      {
        title: '2FA Verification',
        content: 'Your 2FA code is 11223344. This code expires in 5 minutes.',
        expected: '11223344',
      },
      {
        title: 'Security alert',
        content: 'Your login code:\n739104',
        expected: '739104',
      },
    ];

    for (const item of cases) {
      expect(detectTrustedOtpCode(item)).toBe(item.expected);
      expect(triageLocalEvent(item)).toEqual({
        decision: 'direct',
        reason: 'trusted_otp',
        otpCode: item.expected,
      });
    }
  });

  it('sends hard-disqualified and signal-free messages straight to Chat AI', () => {
    const hardDisqualified: Array<{ title: string; content: string }> = [
      {
        title: 'Order Confirmation #482913',
        content: 'Thanks for your purchase! Your order code is 482913.',
      },
      {
        title: 'Your monthly invoice is ready',
        content: 'Invoice #202612 paid. Confirmation code: 482913.',
      },
      {
        title: 'Flash Sale! 30% OFF',
        content: 'Use promo code 888866 at checkout! Verify your cart before midnight.',
      },
      {
        title: '双十二大促福利',
        content: '专属优惠码 888866，满 200 减 50！邀请好友填写邀请码还能再得红包。',
      },
      {
        title: '免费领取验证码套餐',
        content: '企业短信通道低至 0.02 元/条，验证码 10086 秒达！退订回复 T。',
      },
      {
        title: '驿站取件通知',
        content: '您的快递已到达菜鸟驿站，取件码 823041，请凭码领取。',
      },
      {
        title: '[org/repo] Run failed: verify-build',
        content: 'Workflow verify-build failed on main branch. Exit code 1234.',
      },
      {
        title: 'Dependabot security alert',
        content: 'Security alert for lodash (CVE-2026-1234).',
      },
    ];

    for (const item of hardDisqualified) {
      expect(detectTrustedOtpCode(item)).toBeUndefined();
      expect(triageLocalEvent(item)).toEqual({ decision: 'chat', reason: 'hard_disqualified' });
    }

    const noSignal: Array<{ title: string; content: string }> = [
      {
        title: 'Verify your email preferences',
        content: 'Click to update your subscription settings for weekly deals.',
      },
      {
        title: 'Verify your email preferences',
        content: 'Update settings at https://example.com/settings/email-preferences.',
      },
      {
        title: 'Short mail',
        content: '订单 123456 已发货，请注意查收。',
      },
      {
        title: 'Code review',
        content: 'Please check code 4040 in PR #12.',
      },
      {
        title: 'Weekly update',
        content: 'Here is your weekly product summary.',
      },
    ];

    for (const item of noSignal) {
      expect(detectTrustedOtpCode(item)).toBeUndefined();
      expect(triageLocalEvent(item)).toEqual({ decision: 'chat', reason: 'no_instant_signal' });
    }
  });

  it('escalates ambiguous auth/verify/security candidates and couples security alerts to routeSecurityAlerts', () => {
    const ambiguousOtpCases = [
      {
        title: '登录验证',
        content: '验证码 123456，如失效请使用备用验证码 654321。',
      },
      {
        title: 'Marketing with verification code wording',
        content: 'Your verification code is 654321. Unsubscribe from this newsletter anytime.',
      },
      {
        title: 'Too long',
        content: `Your verification code is 654321 ${'a'.repeat(TRUSTED_OTP_MAX_CONTENT_CHARS)}`,
      },
      {
        title: 'One-time code',
        content: 'Your verification code is AB12-CD99.',
      },
    ];
    for (const item of ambiguousOtpCases) {
      expect(detectTrustedOtpCode(item)).toBeUndefined();
      expect(triageLocalEvent(item)).toEqual({ decision: 'escalate', signals: ['otp_like'] });
    }

    expect(
      triageLocalEvent({
        title: 'Sign in to Linear',
        content: 'Click https://linear.example/auth/magic to sign in.',
      }),
    ).toEqual({ decision: 'escalate', signals: ['verify_link'] });

    const securityAlert = {
      title: '新设备登录提醒',
      content: '检测到您的账号在陌生设备登录，如非本人操作请立即修改密码。',
    };
    expect(triageLocalEvent(securityAlert)).toEqual({
      decision: 'escalate',
      signals: ['security_alert'],
    });
    expect(triageLocalEvent(securityAlert, { routeSecurityAlerts: false })).toEqual({
      decision: 'chat',
      reason: 'no_instant_signal',
    });

    expect(
      triageLocalEvent({
        title: 'Security alert: unauthorized order',
        content: 'A new device signed in and placed order confirmation #12345.',
      }),
    ).toEqual({ decision: 'escalate', signals: ['security_alert'] });
  });
});
