import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema } from '@mg/shared';
import { eq } from 'drizzle-orm';
import { buildAiSafeEvent } from '../../src/redaction/ai-safe-event';
import { PlaceholderVault } from '../../src/redaction/placeholder-vault';
import {
  assertCaptureGroupIndex,
  compileSafePattern,
  countCapturingGroups,
  RedactionRuleError,
} from '../../src/redaction/regex-safety';
import { RegexDetector } from '../../src/redaction/regex-detector';
import {
  BUILT_IN_REDACTION_RULES,
  ensureBuiltInRedactionRules,
  findRedactionRuleByKey,
  listRedactionRules,
  updateRedactionRule,
} from '../../src/redaction/rules';
import type { DetectedSpan } from '../../src/redaction/types';
import { isValidCnIdCard, isValidLuhn } from '../../src/redaction/validators';
import { redactionRules } from '../../src/db/schema';
import { createTestRuntime } from '../testing';

const NOW_MS = 1_700_000_000_000;

const VALID_CN_ID = '11010519491231002X';
const INVALID_CN_ID = '110105194912310021';
const VALID_BANK_CARD = '4111111111111111';
const INVALID_LUHN = '1234567890123456';

function manualSpan(
  value: string,
  type: DetectedSpan['type'],
  start = 0,
  ruleKey = 'manual',
): DetectedSpan {
  return {
    start,
    end: start + value.length,
    type,
    value,
    ruleId: `rule:${ruleKey}`,
    ruleKey,
    sortOrder: 0,
  };
}

describe('GB 11643 and Luhn validators', () => {
  it('accepts checksum-valid IDs and rejects checksum-invalid IDs', () => {
    expect(isValidCnIdCard(VALID_CN_ID)).toBe(true);
    expect(isValidCnIdCard(INVALID_CN_ID)).toBe(false);
    expect(isValidCnIdCard('110105194913320021')).toBe(false);
  });

  it('accepts Luhn-valid bank cards and rejects ordinary order numbers', () => {
    expect(isValidLuhn(VALID_BANK_CARD)).toBe(true);
    expect(isValidLuhn('378282246310005')).toBe(true);
    expect(isValidLuhn('4111111111111112')).toBe(false);
    expect(isValidLuhn(INVALID_LUHN)).toBe(false);
    expect(isValidLuhn('2026121100012345')).toBe(false);
    expect(isValidLuhn('0000000000000000')).toBe(false);
  });
});

describe('built-in redaction rules', () => {
  it('seeds all built-in rules idempotently without overriding operator toggles', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const initial = listRedactionRules(runtime.db);
      expect(initial.length).toBe(BUILT_IN_REDACTION_RULES.length);
      expect(initial.every((rule) => rule.builtIn)).toBe(true);

      const idRule = findRedactionRuleByKey(runtime.db, 'cn-id-card');
      expect(idRule?.validator).toBe('cn_id');
      expect(idRule?.placeholderType).toBe('ID_CARD');

      for (const rule of listRedactionRules(runtime.db)) {
        updateRedactionRule(runtime.db, rule.id, { enabled: false }, NOW_MS);
      }
      runtime.db.db
        .update(redactionRules)
        .set({ pattern: 'stale-pattern' })
        .where(eq(redactionRules.id, 'builtin:cn-mobile-number'))
        .run();

      ensureBuiltInRedactionRules(runtime.db, NOW_MS + 1000);
      const refreshed = listRedactionRules(runtime.db);
      expect(refreshed.length).toBe(initial.length);
      expect(refreshed.every((rule) => rule.enabled)).toBe(false);
      expect(findRedactionRuleByKey(runtime.db, 'cn-mobile-number')?.pattern).toContain('1[3-9]');
      expect(findRedactionRuleByKey(runtime.db, 'cn-id-card-shape')?.validator).toBe('none');
    } finally {
      runtime.close();
    }
  });

  it('redacts short Bearer credentials and checksum-invalid ID-shaped numbers', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const detector = new RegexDetector(listRedactionRules(runtime.db));
      const text = [
        "curl -H 'Authorization: Bearer sk-short123' http://example.test",
        `id: ${INVALID_CN_ID}`,
        'id: 430428200005153323',
        'mobile: 13800138000',
      ].join('\n');

      const spans = detector.detect(text);
      const values = spans.map((span) => span.value);
      expect(values).toContain('sk-short123');
      expect(values).toContain(INVALID_CN_ID);
      expect(values).toContain('13800138000');
      expect(spans.find((span) => span.value === INVALID_CN_ID)?.type).toBe('ID_CARD');
      expect(values).toContain('430428200005153323');
      expect(spans.find((span) => span.value === '430428200005153323')?.type).toBe('ID_CARD');
    } finally {
      runtime.close();
    }
  });

  it('detects OTP, CN ID, bank card, phone, Slack webhook and API key while skipping order numbers', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const detector = new RegexDetector(listRedactionRules(runtime.db));
      const text = [
        `验证码 482913，5 分钟内有效。`,
        `订单号 2026121100012345。`,
        `身份证 ${VALID_CN_ID}，卡号 ${VALID_BANK_CARD}。`,
        '手机号 13800138000。',
        'key=sk-abcdefghijklmnopqrstuvwxyz012345',
        [
          'https://hooks.slack.com',
          'services',
          'T00000000',
          'B00000000',
          'XXXXXXXXXXXXXXXXXXXXXXXX',
        ].join('/'),
      ].join(' ');

      const spans = detector.detect(text);
      const values = spans.map((span) => span.value);
      expect(values).toContain('482913');
      expect(values).toContain(VALID_CN_ID);
      expect(values).toContain(VALID_BANK_CARD);
      expect(values).toContain('13800138000');
      expect(values).toContain('sk-abcdefghijklmnopqrstuvwxyz012345');
      expect(values).toContain(
        [
          'https://hooks.slack.com',
          'services',
          'T00000000',
          'B00000000',
          'XXXXXXXXXXXXXXXXXXXXXXXX',
        ].join('/'),
      );
      expect(values).not.toContain('2026121100012345');
      expect(spans.find((span) => span.value === '482913')?.type).toBe('OTP');
      expect(spans.find((span) => span.value === VALID_CN_ID)?.type).toBe('ID_CARD');
    } finally {
      runtime.close();
    }
  });

  it('masks reversed and blank-line OTPs while leaving order and promo codes unmasked', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const detector = new RegexDetector(listRedactionRules(runtime.db));
      const text = [
        '847291 is your verification code.',
        '请输入以下动态码：\n\n551209',
        'Order code 482913 confirmed.',
        'Promo code 888866 at checkout.',
      ].join('\n');

      const spans = detector.detect(text);
      const otpValues = spans.filter((span) => span.type === 'OTP').map((span) => span.value);
      expect(otpValues).toContain('847291');
      expect(otpValues).toContain('551209');
      expect(otpValues).not.toContain('482913');
      expect(otpValues).not.toContain('888866');
    } finally {
      runtime.close();
    }
  });

  it('rejects unsafe custom patterns and invalid capture-group indexes', () => {
    expect(() => compileSafePattern('(a+)+$', 'g')).toThrow(RedactionRuleError);
    expect(() => compileSafePattern('(a|a)+$', 'g')).toThrow(RedactionRuleError);
    expect(() => compileSafePattern('(.*)*', 'g')).toThrow(RedactionRuleError);
    expect(() => compileSafePattern('a'.repeat(600), 'g')).toThrow(RedactionRuleError);
    expect(() => compileSafePattern('ORD-\\d{8}', 'g')).not.toThrow();

    expect(countCapturingGroups('a(b)(?:c)(?<d>e)(?<=f)')).toBe(2);
    expect(() => assertCaptureGroupIndex('ORD-(\\d{8})', 2)).toThrow(RedactionRuleError);

    const detector = new RegexDetector(
      [
        {
          id: 'r1',
          key: 'custom-r1',
          name: 'Order',
          description: '',
          category: 'custom',
          placeholderType: 'CUSTOM',
          pattern: 'ORD-\\d{8}',
          flags: 'g',
          validator: 'none',
          captureGroup: 0,
          enabled: true,
          builtIn: false,
          sortOrder: 1,
          createdAt: '',
          updatedAt: '',
        },
      ],
      { maxTextLength: 10 },
    );
    expect(() => detector.detect('x'.repeat(11))).toThrow('exceeds the 10 character scan limit');
  });
});

describe('PlaceholderVault', () => {
  it('derives deterministic typed HMAC tokens and restores exact values', () => {
    const vault = new PlaceholderVault();
    try {
      const first = vault.protect('OTP 482913', [manualSpan('482913', 'OTP', 4)]);
      const second = vault.protect('again 482913', [manualSpan('482913', 'OTP', 6)]);
      const otpPlaceholder = first.spans[0]?.placeholder;
      expect(otpPlaceholder).toMatch(/^\{\{OTP_[a-f0-9]{12}\}\}$/);
      expect(second.spans[0]?.placeholder).toBe(otpPlaceholder);
      expect(first.text).toBe(`OTP ${otpPlaceholder}`);

      const typed = vault.protect('482913', [manualSpan('482913', 'CUSTOM')]);
      expect(typed.spans[0]?.placeholder).not.toBe(otpPlaceholder);

      const restore = vault.restore(`${otpPlaceholder}`);
      expect(restore.text).toBe('482913');
      expect(restore.restoredCount).toBe(1);
      expect(restore.corrupted).toEqual([]);
    } finally {
      vault.destroy();
    }
  });

  it('uses a fresh per-request key and refuses use after destroy', () => {
    const first = new PlaceholderVault();
    const second = new PlaceholderVault();
    const tokenA = first.protect('482913', [manualSpan('482913', 'OTP')]).spans[0]?.placeholder;
    const tokenB = second.protect('482913', [manualSpan('482913', 'OTP')]).spans[0]?.placeholder;
    expect(tokenA).not.toBe(tokenB);

    first.destroy();
    second.destroy();
    expect(() => first.restore('x')).toThrow('destroyed');
  });

  it('flags corrupted, invented or truncated placeholders for safe fallback', () => {
    const vault = new PlaceholderVault();
    try {
      expect(vault.restore('summary {{OTP_ffffffffffff}}').corrupted).toHaveLength(1);
      expect(vault.restore('summary {{OTP_ab12cd34 and more').corrupted).toHaveLength(1);
      expect(vault.restore('summary {{OTP_ab').corrupted).toHaveLength(1);
      expect(vault.restore('summary {{otp_ffffffffffff}}').corrupted).toHaveLength(1);
    } finally {
      vault.destroy();
    }
  });
});

describe('AiSafeEvent redaction boundary', () => {
  it('masks every outbound text field and reports precise span offsets', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const detector = new RegexDetector(listRedactionRules(runtime.db));
      const vault = new PlaceholderVault();
      const event = canonicalEventSchema.parse({
        schemaVersion: 1,
        eventId: 'evt-redaction',
        idempotencyKey: 'idem-redaction',
        sourceType: 'sms',
        sourceKey: 'android-sms',
        occurredAt: '2026-12-11T01:00:00.000Z',
        receivedAt: '2026-12-11T01:00:01.000Z',
        sender: { name: 'Bank', platformId: '13800138000' },
        title: `验证码 482913`,
        content: `您的验证码为 482913，卡号 ${VALID_BANK_CARD}`,
        tags: ['sms'],
        metadata: { sim: 1 },
      });

      const { aiSafeEvent, reports } = await buildAiSafeEvent(event, detector, vault);
      const serialized = JSON.stringify(aiSafeEvent);
      expect(serialized).not.toContain('482913');
      expect(serialized).not.toContain(VALID_BANK_CARD);
      expect(serialized).toContain('{{OTP_');
      expect(serialized).toContain('{{BANK_CARD_');
      expect(reports.map((report) => report.field)).toContain('title');
      expect(reports.map((report) => report.field)).toContain('content');

      const contentReport = reports.find((report) => report.field === 'content');
      expect(contentReport?.spans[0]?.start).toBe(event.content.indexOf('482913'));
      expect(contentReport?.spans[0]?.end).toBe(event.content.indexOf('482913') + 6);
      vault.destroy();
    } finally {
      runtime.close();
    }
  });
});
