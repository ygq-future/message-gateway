import type { CanonicalEvent } from '@mg/shared';

export const TRUSTED_OTP_MAX_CONTENT_CHARS = 600;

/**
 * High-signal disqualifiers for messages that mention "code" / "verify" / "验证码" in a
 * non-authentication context (marketing, coupons, orders, CI logs, package pickups).
 * False negatives simply fall through to Layer 1 (System One) or Layer 2 (Chat AI).
 */
const DISQUALIFIER_RE =
  /优惠码|兑换码|邀请码|折扣码|推荐码|口令红包|取件码|提货码|核销码|运单号|快递|驿站|订单号|预订|预约|大促|满\s*\d+\s*减|红包|领券|套餐|低至|短信通道|营销|广告|退订|\b(?:promo(?:tion(?:al)?)?|discount|coupon|voucher|referral|invite|invitation|gift|order|tracking|confirmation|booking|reservation|invoice|receipt|exit|error|status|zip|postal|area)\s+(?:code|number|id)\b|\b(?:unsubscribe|newsletter|digest|weekly|flash\s+sale|checkout|cart|dependabot|workflow|run\s+failed|email\s+preferences|subscription\s+settings)\b/i;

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

export type LocalInstantReason = 'trusted_otp';

export interface LocalInstantVerdict {
  readonly matched: true;
  readonly reason: LocalInstantReason;
  readonly otpCode: string;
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
  if (DISQUALIFIER_RE.test(combined)) return undefined;

  const codes = new Set<string>();
  collectCodes(event.title, codes);
  collectCodes(event.content, codes);
  if (codes.size !== 1) return undefined;
  return codes.values().next().value;
}

/**
 * Evaluates whether an event qualifies for the zero-latency trusted local fast path.
 * Returns `undefined` when the event should continue to semantic classification or Chat AI.
 */
export function classifyLocalInstantEvent(
  event: Pick<CanonicalEvent, 'title' | 'content'>,
): LocalInstantVerdict | undefined {
  const otpCode = detectTrustedOtpCode(event);
  if (!otpCode) return undefined;
  return { matched: true, reason: 'trusted_otp', otpCode };
}
