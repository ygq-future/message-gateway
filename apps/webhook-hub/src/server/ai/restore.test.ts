import { describe, expect, it } from 'bun:test';
import { PlaceholderVault } from '../redaction/placeholder-vault';
import { includeVerificationCode, restoreAiPatch } from './restore';
import { aiPatchSchema, type AiPatch } from './types';

function basePatch(overrides: Partial<AiPatch> = {}): AiPatch {
  return aiPatchSchema.parse({ shouldNotify: true, summary: 'ok', ...overrides });
}

describe('restoreAiPatch', () => {
  it('keeps repeated OTPs once and never chooses between distinct codes or sender metadata', () => {
    const code = {
      type: 'OTP' as const,
      placeholder: '{{OTP_abcdef123456}}',
      start: 0,
      end: 6,
      ruleId: 'otp',
      ruleKey: 'otp',
    };
    const second = { ...code, placeholder: '{{OTP_123456abcdef}}' };
    const patch = basePatch({ summary: '有效期 10 分钟' });
    const repeated = includeVerificationCode(patch, [
      { field: 'title', spans: [code] },
      { field: 'content', spans: [code] },
      { field: 'sender.name', spans: [second] },
    ]);
    expect(repeated.summary).toBe(`有效期 10 分钟\n${code.placeholder}`);
    expect(includeVerificationCode(repeated, [{ field: 'content', spans: [code] }]).summary).toBe(
      repeated.summary,
    );
    expect(
      includeVerificationCode(patch, [{ field: 'content', spans: [code, second] }]).summary,
    ).toBe(patch.summary);
    expect(includeVerificationCode(patch, [{ field: 'sender.name', spans: [code] }]).summary).toBe(
      patch.summary,
    );
  });

  it('restores placeholders in title, summary, reason, keyPoints, actions and tags', () => {
    const vault = new PlaceholderVault();
    try {
      const protectedText = vault.protect('482913', [
        {
          start: 0,
          end: 6,
          type: 'OTP',
          value: '482913',
          ruleId: 'otp',
          ruleKey: 'otp',
          sortOrder: 0,
        },
      ]).text;
      const raw = basePatch({
        title: `code ${protectedText}`,
        summary: `Your code is ${protectedText}`,
        reason: `contains ${protectedText}`,
        keyPoints: [`point ${protectedText}`],
        actions: [`use ${protectedText}`],
        tags: [`tag-${protectedText}`],
      });

      const restored = restoreAiPatch(vault, raw);
      expect(restored.corrupted).toEqual([]);
      expect(restored.patch.title).toBe('code 482913');
      expect(restored.patch.summary).toBe('Your code is 482913');
      expect(restored.patch.reason).toBe('contains 482913');
      expect(restored.patch.keyPoints).toEqual(['point 482913']);
      expect(restored.patch.actions).toEqual(['use 482913']);
      expect(restored.patch.tags).toEqual(['tag-482913']);
      // The placeholder-safe copy stays untouched for audit persistence.
      expect(raw.summary).toContain('{{OTP_');
    } finally {
      vault.destroy();
    }
  });

  it('reports corrupted placeholders from any structured field', () => {
    const vault = new PlaceholderVault();
    try {
      vault.protect('482913', [
        {
          start: 0,
          end: 6,
          type: 'OTP',
          value: '482913',
          ruleId: 'otp',
          ruleKey: 'otp',
          sortOrder: 0,
        },
      ]);
      const corrupted = restoreAiPatch(
        vault,
        basePatch({ keyPoints: ['invented {{OTP_ffffffffffff}}'] }),
      );
      expect(corrupted.corrupted.length).toBeGreaterThan(0);
    } finally {
      vault.destroy();
    }
  });
});
