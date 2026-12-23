import type { CanonicalEvent } from '@mg/shared';
import { AI_INPUT_WINDOW, PRE_SCREEN_LIMITS } from '@mg/shared/contracts';

export const TRUSTED_OTP_MAX_CONTENT_CHARS = PRE_SCREEN_LIMITS.trustedOtpMaxContentChars;

const ESCALATION_HEAD_CHARS = AI_INPUT_WINDOW.headChars;
const ESCALATION_TAIL_CHARS = AI_INPUT_WINDOW.tailChars;
const ESCALATION_MAX_CHARS = AI_INPUT_WINDOW.maxChars;

/**
 * Hard non-authentication indicators (marketing, coupons, orders, pickups, CI runs).
 * Block direct OTP bypass and prevent OTP/verify-link escalation to Layer 1.
 */
const HARD_DISQUALIFIER_RE =
  /优惠码|兑换码|邀请码|折扣码|推荐码|口令红包|取件码|提货码|核销码|运单号|快递|驿站|订单号|预订|预约|大促|满\s*\d+\s*减|红包|领券|套餐|低至|短信通道|营销|广告|\b(?:promo(?:tion(?:al)?)?|discount|coupon|voucher|referral|invite|invitation|gift|order|tracking|confirmation|booking|reservation|invoice|receipt|exit|error|status|zip|postal|area)\s+(?:code|number|id)\b|\b(?:flash\s+sale|checkout|cart|dependabot|workflow|run\s+failed)\b/i;

/**
 * Soft footer indicators common in legitimate verification/security emails.
 * Block zero-latency direct bypass, while still allowing strong signals to escalate to Layer 1.
 */
const SOFT_DISQUALIFIER_RE =
  /退订|\b(?:unsubscribe|newsletter|digest|weekly|email\s+preferences|subscription\s+settings)\b/i;

/** Dependency/CI advisories that use "security alert" wording without representing account compromise. */
const CI_ALERT_DISQUALIFIER_RE = /\b(?:dependabot|workflow|run\s+failed|cve-\d{4}-\d+)\b/i;

const CN_OTP_KEYWORD = String.raw`(?:短信|登录|注册|支付|交易|绑定|找回|重置|安全)?(?:验证码|校验码|动态码|一次性密码|安全码)|(?:登录|注册|安全|身份|验证)确认码`;

const EN_OTP_KEYWORD = String.raw`\b(?:verification|security|login|sign[-\s]?in|signin|2fa|two[-\s]?factor|auth(?:entication)?|one[-\s]?time)\s+(?:code|passcode|password)\b|\b(?:otp|passcode)\b`;

/** Same-line separator or a colon-terminated label followed by up to one blank line. */
const KEYWORD_TO_CODE_GAP = String.raw`(?:[^0-9\r\n]{0,16}|[：: \t]{0,6}\r?\n[ \t]{0,8}\r?\n?[ \t]{0,8})`;

const OTP_FORWARD_RE = new RegExp(
  String.raw`(?:${CN_OTP_KEYWORD}|${EN_OTP_KEYWORD})${KEYWORD_TO_CODE_GAP}(?<!\d)(\d{4,8})(?!\d)`,
  'gi',
);

const OTP_REVERSED_CN_RE = new RegExp(
  String.raw`(?<!\d)(\d{4,8})(?!\d)[ \t]*(?:是您的|是你的|为您的|为你的|为|是)[ \t]*(?:${CN_OTP_KEYWORD})`,
  'gi',
);

const OTP_REVERSED_EN_RE = new RegExp(
  String.raw`(?<!\d)(\d{4,8})(?!\d)[ \t]+(?:is[ \t]+(?:your|the))[ \t]+(?:${EN_OTP_KEYWORD})`,
  'gi',
);

const OTP_PATTERNS = [OTP_FORWARD_RE, OTP_REVERSED_CN_RE, OTP_REVERSED_EN_RE] as const;

const OTP_LIKE_RE = new RegExp(
  String.raw`(?:${CN_OTP_KEYWORD}|${EN_OTP_KEYWORD}|\b\d{1,2}[-\s]?digit\s+(?:login\s+|verification\s+|security\s+|one[-\s]?time\s+)?code\b|\d\s*位(?:数字)?(?:登录|验证|安全|动态)?码)`,
  'i',
);

const URL_PRESENCE_RE = /https?:\/\/[^\s]+|\bwww\.[^\s]+/i;
const VERIFY_LINK_URL_PATH_RE =
  /https?:\/\/[^\s]*(?:auth|login|signin|sign-in|verify|confirm|activate|magic|reset|password|token)[^\s]*/i;
const VERIFY_LINK_ACTION_RE =
  /验证(?:您的|你的|此|该)?(?:邮箱|电子邮件|邮件|账户|账号|身份|登录)|确认(?:您的|你的)?(?:邮箱|账户|账号|注册)|点击.{0,12}(?:验证|确认|激活|登录|重置密码)|重置密码|重设密码|找回密码|激活(?:您的|你的)?(?:账户|账号)|一键登录|免密登录|登录链接|魔法链接|\b(?:verify\s+(?:your\s+)?(?:email(?!\s+(?:preferences|settings|subscription|notifications))(?:\s+address)?|account|identity|sign[-\s]?in|login|registration)|confirm\s+(?:your\s+)?(?:email(?:\s+address)?|account|registration)|activate\s+(?:your\s+)?account|magic\s+link|sign[-\s]?in\s+link|log[-\s]?in\s+link|to\s+(?:sign\s+in|log\s+in)|click\s+(?:here\s+|the\s+link\s+|below\s+)?to\s+(?:sign\s+in|log\s+in|verify|confirm|activate|reset)|reset\s+(?:your\s+)?password|set\s+(?:your\s+|a\s+new\s+)?password|password\s+reset|one[-\s]?time\s+link|complete\s+(?:your\s+)?(?:sign[-\s]?in|login|registration|verification))\b/i;

const SECURITY_ALERT_RE =
  /新设备(?:登录|登陆)|异地(?:登录|登陆)|异常(?:登录|登陆|访问|操作)|陌生设备|未经授权|非本人操作(?:请立即|请尽快|请修改)|密码已(?:修改|更改|重置)|已禁用(?:两步验证|双重验证|2FA)|已关闭(?:两步验证|双重验证|2FA)|开启了?(?:两步验证|双重验证|2FA)|停用(?:了两步验证|双重验证|2FA)|绑定了?(?:新设备|新手机号|新邮箱)|解绑了?(?:手机|邮箱)|API\s*(?:密钥|Key).{0,8}(?:创建|撤销|泄露|更改)|安全警告|安全提醒|账户安全|账号安全|可疑登录|可疑活动|盗号|风险提示|\b(?:new\s+(?:device|location|ip|browser|sign[-\s]?in|login)|unrecognized\s+(?:device|login|sign[-\s]?in|browser|location)|unusual\s+(?:sign[-\s]?in|login|activity)|suspicious\s+(?:sign[-\s]?in|login|activity)|unauthorized\s+(?:access|login|sign[-\s]?in|attempt)|password\s+(?:was\s+|has\s+been\s+)?(?:changed|updated|reset)|(?:2fa|mfa|two[-\s]?factor|multi[-\s]?factor)\s+(?:was\s+|has\s+been\s+)?(?:disabled|turned\s+off|removed|changed|enabled)|recovery\s+codes?\s+(?:generated|viewed|used)|security\s+(?:alert|warning|notice)|account\s+compromised|new\s+ssh\s+key|passkey\s+(?:added|removed)|email\s+address\s+(?:was\s+|has\s+been\s+)?changed|phone\s+number\s+(?:was\s+|has\s+been\s+)?changed|login\s+attempt\s+(?:blocked|detected)|sign[-\s]?in\s+attempt\s+(?:blocked|detected))\b/i;

export type LocalEscalationSignal = 'otp_like' | 'verify_link' | 'security_alert';

export type LocalTriageVerdict =
  | { readonly decision: 'direct'; readonly reason: 'trusted_otp'; readonly otpCode: string }
  | { readonly decision: 'escalate'; readonly signals: readonly LocalEscalationSignal[] }
  | { readonly decision: 'chat'; readonly reason: 'no_instant_signal' | 'hard_disqualified' };

export interface LocalTriageOptions {
  /** When false, security alert terms alone do not escalate to Layer 1. Defaults to true. */
  readonly routeSecurityAlerts?: boolean;
}

function collectCodes(text: string, out: Set<string>): void {
  if (text.length === 0) return;
  for (const pattern of OTP_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const code = match[1];
      if (code) out.add(code);
    }
  }
}

/**
 * Precision-first local OTP detection (Layer 0).
 *
 * Only accepts short messages containing a single unambiguous 4–8 digit code paired with an
 * explicit authentication/OTP phrase, and rejects messages with spam, marketing, order, pickup,
 * or CI disqualifiers so uncertain cases defer to System One or Chat AI.
 */
export function detectTrustedOtpCode(
  event: Pick<CanonicalEvent, 'title' | 'content'>,
): string | undefined {
  if (event.content.length > TRUSTED_OTP_MAX_CONTENT_CHARS) return undefined;
  const combined = event.title ? `${event.title}\n${event.content}` : event.content;
  if (HARD_DISQUALIFIER_RE.test(combined) || SOFT_DISQUALIFIER_RE.test(combined)) return undefined;

  const codes = new Set<string>();
  collectCodes(event.title, codes);
  collectCodes(event.content, codes);
  if (codes.size !== 1) return undefined;
  return codes.values().next().value;
}

function buildEscalationText(event: Pick<CanonicalEvent, 'title' | 'content'>): string {
  const combined = event.title ? `${event.title}\n${event.content}` : event.content;
  if (combined.length <= ESCALATION_MAX_CHARS) return combined;
  return `${combined.slice(0, ESCALATION_HEAD_CHARS)}\n${combined.slice(-ESCALATION_TAIL_CHARS)}`;
}

function hasVerifyLinkSignal(text: string): boolean {
  if (!URL_PRESENCE_RE.test(text)) return false;
  return VERIFY_LINK_ACTION_RE.test(text) || VERIFY_LINK_URL_PATH_RE.test(text);
}

/**
 * Tri-state Layer 0 pre-screen for instant messages:
 * - `direct`: high-precision OTP bypass (0ms, zero external calls).
 * - `escalate`: ambiguous auth/verify/security candidate worth confirming with Layer 1.
 * - `chat`: hard-disqualified or signal-free message that skips Layer 1 and goes straight to Chat AI.
 */
export function triageLocalEvent(
  event: Pick<CanonicalEvent, 'title' | 'content'>,
  options?: LocalTriageOptions,
): LocalTriageVerdict {
  const otpCode = detectTrustedOtpCode(event);
  if (otpCode) return { decision: 'direct', reason: 'trusted_otp', otpCode };

  const text = buildEscalationText(event);
  const hardDisqualified = HARD_DISQUALIFIER_RE.test(text);
  const signals: LocalEscalationSignal[] = [];

  if (!hardDisqualified) {
    if (OTP_LIKE_RE.test(text)) signals.push('otp_like');
    if (hasVerifyLinkSignal(text)) signals.push('verify_link');
  }
  if (
    (options?.routeSecurityAlerts ?? true) &&
    !CI_ALERT_DISQUALIFIER_RE.test(text) &&
    SECURITY_ALERT_RE.test(text)
  ) {
    signals.push('security_alert');
  }

  if (signals.length > 0) return { decision: 'escalate', signals };
  return {
    decision: 'chat',
    reason: hardDisqualified ? 'hard_disqualified' : 'no_instant_signal',
  };
}
