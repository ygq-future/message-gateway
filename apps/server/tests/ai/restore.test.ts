import { describe, expect, it } from 'bun:test';
import { PlaceholderVault } from '../../src/redaction/placeholder-vault';
import {
  allowedSourceUrlsInText,
  confirmationUrlsInText,
  includeConfirmationLinks,
  includeVerificationCode,
  messageUrls,
  restoreAiPatch,
  sourceLinkLabelsInText,
} from '../../src/ai/restore';
import { aiPatchSchema, type AiPatch } from '../../src/ai/types';

const CONFIRM_URL = 'http://manager.example.org/account/confirm-email/abc:123:def/';
const SUPPORT_URL = 'https://support.example.org/help';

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

  it('keeps a confirmation link when the model omits it and ignores unrelated support links', () => {
    const content = `Confirm email address:\n${CONFIRM_URL}\n\nSupport URL: ${SUPPORT_URL}`;
    const patch = basePatch({ summary: 'Please confirm your email address.' });
    const linked = includeConfirmationLinks(patch, [], { title: '', content });
    expect(linked.summary).toBe(`Please confirm your email address.\n${CONFIRM_URL}`);
    expect(linked.summary).not.toContain(SUPPORT_URL);
    expect(confirmationUrlsInText(content)).toEqual([CONFIRM_URL]);
    for (const label of ['URL:', 'Link:', '1.']) {
      const opaque = 'https://example.org/c/abc';
      expect(confirmationUrlsInText(`Confirm your email:\n${label} ${opaque}`)).toEqual([opaque]);
    }

    const extended = includeConfirmationLinks(basePatch({ summary: `${CONFIRM_URL}extra` }), [], {
      title: '',
      content: `\n${CONFIRM_URL}`,
    });
    expect(extended.summary.split('\n')).toEqual([`${CONFIRM_URL}extra`, CONFIRM_URL]);

    const alreadyInSummary = includeConfirmationLinks(
      basePatch({ summary: `Please confirm: ${CONFIRM_URL}` }),
      [],
      { title: '', content },
    );
    expect(alreadyInSummary.summary.match(/confirm-email/g)).toHaveLength(1);

    const alreadyInKeyPoints = includeConfirmationLinks(
      basePatch({ summary: 'Please confirm.', keyPoints: [CONFIRM_URL] }),
      [],
      { title: '', content },
    );
    expect(alreadyInKeyPoints.summary).toBe('Please confirm.');

    const repeated = includeConfirmationLinks(basePatch({ summary: 'Please confirm.' }), [], {
      title: '',
      content: `${CONFIRM_URL}\nConfirm again:\n${CONFIRM_URL}`,
    });
    expect(repeated.summary).toBe(`Please confirm.\n${CONFIRM_URL}`);

    const supportOnly = includeConfirmationLinks(basePatch({ summary: 'Please confirm.' }), [], {
      title: '',
      content: `Support URL: ${SUPPORT_URL}`,
    });
    expect(supportOnly.summary).toBe('Please confirm.');

    const adjacentUnrelated = includeConfirmationLinks(
      basePatch({ summary: 'Please confirm.' }),
      [],
      { title: '', content: `Confirm email address:\n${CONFIRM_URL}\nhttps://example.org/other` },
    );
    expect(adjacentUnrelated.summary).toBe(`Please confirm.\n${CONFIRM_URL}`);

    const wikiUrl = 'https://en.wikipedia.org/wiki/Markdown_(markup_language)';
    const extracted = [...messageUrls(`See (ref: ${wikiUrl}).`)].map((entry) => entry.url);
    expect(extracted).toEqual([wikiUrl]);
  });

  it('appends a redacted confirmation link as a placeholder and restores it locally', () => {
    const vault = new PlaceholderVault();
    try {
      const content = `Confirm email address:\n${CONFIRM_URL}\n\nSupport URL: ${SUPPORT_URL}`;
      const start = content.indexOf(CONFIRM_URL);
      const protectedContent = vault.protect(content, [
        {
          start,
          end: start + CONFIRM_URL.length,
          type: 'URL',
          value: CONFIRM_URL,
          ruleId: 'test-url',
          ruleKey: 'test-url',
          sortOrder: 0,
        },
      ]);
      const placeholder = protectedContent.spans[0]?.placeholder;
      if (!placeholder) throw new Error('Expected a URL placeholder');

      const linked = includeConfirmationLinks(
        basePatch({ summary: 'Please confirm.' }),
        [{ field: 'content', spans: protectedContent.spans }],
        { title: '', content },
      );
      expect(linked.summary).toBe(`Please confirm.\n${placeholder}`);
      expect(linked.summary).not.toContain(CONFIRM_URL);

      const restored = restoreAiPatch(vault, linked);
      expect(restored.corrupted).toEqual([]);
      expect(restored.patch.summary).toBe(`Please confirm.\n${CONFIRM_URL}`);
    } finally {
      vault.destroy();
    }
  });

  it('restores a confirmation URL that carries a redacted query parameter', () => {
    const vault = new PlaceholderVault();
    try {
      const url = 'https://example.org/confirm?token=abc123';
      const content = `Confirm your email:\n${url}`;
      const start = content.indexOf('abc123');
      const protectedContent = vault.protect(content, [
        {
          start,
          end: start + 'abc123'.length,
          type: 'SECRET',
          value: 'abc123',
          ruleId: 'test-secret',
          ruleKey: 'test-secret',
          sortOrder: 0,
        },
      ]);
      const linked = includeConfirmationLinks(
        basePatch({ summary: 'Confirm now.' }),
        [{ field: 'content', spans: protectedContent.spans }],
        { title: '', content },
      );
      expect(linked.summary).toContain('{{SECRET_');
      expect(linked.summary).not.toContain('abc123');
      expect(restoreAiPatch(vault, linked).patch.summary).toBe(`Confirm now.\n${url}`);
    } finally {
      vault.destroy();
    }
  });

  it('rescues omitted GitHub issue and linked screenshot URLs while excluding logos, unsubscribe, and app store links', () => {
    const issueUrl = 'https://github.com/ygq-future/cpa-workbuddy/issues/20';
    const imageUrl = 'https://github.com/user-attachments/assets/abc-123';
    const logoUrl = 'https://facebook.com/images/brand_portal/meta_logo.png';
    const unsubUrl = 'https://github.com/notifications/unsubscribe-auth/TOKEN123';
    const iosUrl = 'https://apps.apple.com/app/github/id1477376905';
    const content = [
      `Hollow288 created an issue ([ygq-future/cpa-workbuddy#20](${issueUrl}))`,
      `[Image: image (view on web)](${imageUrl})`,
      logoUrl,
      `Reply directly, [view it on GitHub](${issueUrl}) or [unsubscribe](${unsubUrl}).`,
      `GitHub Mobile for [iOS](${iosUrl}).`,
    ].join('\n');

    const linked = includeConfirmationLinks(
      basePatch({ summary: 'GitHub Issue #20 反馈：搜索框触发自动填充。' }),
      [],
      { title: '[ygq-future/cpa-workbuddy] Issue #20', content },
    );
    expect(linked.summary).toContain(issueUrl);
    expect(linked.summary).toContain(imageUrl);
    expect(linked.summary).not.toContain(logoUrl);
    expect(linked.summary).not.toContain(unsubUrl);
    expect(linked.summary).not.toContain(iosUrl);

    const allowed = allowedSourceUrlsInText(content);
    expect(allowed).toContain(issueUrl);
    expect(allowed).toContain(imageUrl);
    expect(allowed).not.toContain(logoUrl);
    expect(allowed).not.toContain(unsubUrl);
    expect(allowed).not.toContain(iosUrl);

    const labels = sourceLinkLabelsInText(content);
    expect(labels.get(issueUrl)).toBe('ygq-future/cpa-workbuddy#20');
    expect(labels.get(imageUrl)).toBe('Image: image (view on web)');
  });

  it('recognizes forgot_password paths as confirmation/reset links', () => {
    const resetUrl = 'https://auth.meta.com/forgot_password/';
    expect(confirmationUrlsInText(`[这不是我](${resetUrl})`)).toEqual([resetUrl]);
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
