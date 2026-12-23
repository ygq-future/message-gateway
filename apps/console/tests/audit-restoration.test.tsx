import type { AiPatch, AuditRecord, AuditSpanHit } from '@mg/shared/contracts';
import { describe, it, expect } from 'bun:test';
import { CodeBlock, MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { AuditEventJson, AuditOriginalToggle } from '../src/features/audit/AuditRedaction';
import {
  auditEventJson,
  auditRedactionSegments,
  maskAiOutput,
  maskAuditEvent,
} from '../src/features/audit/audit-masking';

const contentText = 'Verify 482913 now';
const addressText = 'alice@example.com';
const event: AuditRecord['normalized']['event'] = {
  schemaVersion: 1,
  eventId: 'evt-1',
  idempotencyKey: 'idem-1',
  sourceType: 'email',
  sourceKey: 'inbox',
  occurredAt: '2026-12-19T01:00:00.000Z',
  receivedAt: '2026-12-19T01:00:01.000Z',
  sender: { address: addressText },
  title: 'Sign in',
  content: contentText,
  tags: [],
  metadata: { recipientAddress: addressText, copies: [{ mailbox: addressText }] },
};

const hits: AuditSpanHit[] = [
  {
    field: 'content',
    placeholder: '{{OTP_abc123}}',
    type: 'OTP',
    start: 7,
    end: 13,
    ruleId: '1',
    ruleKey: 'otp',
  },
  {
    field: 'sender.address',
    placeholder: '{{EMAIL_def456}}',
    type: 'EMAIL',
    start: 0,
    end: addressText.length,
    ruleId: '2',
    ruleKey: 'email',
  },
];

const redaction: AuditRecord['redaction'] = {
  totalHits: hits.length,
  byType: { OTP: 1, EMAIL: 1 },
  byField: { content: 1, 'sender.address': 1 },
  hits,
};

function render(revealed: boolean, canReveal = true, locale: 'zh-CN' | 'en-US' = 'zh-CN'): string {
  return renderToStaticMarkup(
    <MgUiProvider defaultLocale={locale} defaultTheme="light">
      <AuditEventJson
        event={event}
        redaction={redaction}
        revealed={revealed}
        canReveal={canReveal}
        onToggle={() => {}}
      />
    </MgUiProvider>,
  );
}

describe('audit normalized event JSON', () => {
  it('shows the masked normalized event with placeholders highlighted in place', () => {
    const html = render(false);
    expect(html).toContain('标准化事件');
    expect(html).toContain('2 处命中');
    expect(html).toContain('Verify');
    expect(html).toContain('{{OTP_abc123}}');
    expect(html).toContain('now');
    expect(html).toContain('{{EMAIL_def456}}');
    expect(html).not.toContain('482913');
    expect(html).not.toContain('alice@example.com');
    expect(html).toContain('bg-warning-soft');
    expect(html).toContain('占位符已按原位置标出');
    expect(html).not.toContain('AI 请求脱敏');
  });

  it('restores each value in place and highlights it only when revealed', () => {
    const html = render(true);
    expect(html).toContain('Verify');
    expect(html).toContain('482913');
    expect(html).toContain('now');
    expect(html).toContain('alice@example.com');
    expect(html).not.toContain('{{OTP_abc123}}');
    expect(html).not.toContain('{{EMAIL_def456}}');
    expect(html).toContain('bg-success-soft');
    expect(html).toContain('已显示原文');
  });

  it('keeps long JSON lines scrollable with an accessible wrap toggle by default', () => {
    const html = render(false);
    expect(html).toContain('overflow-x-auto whitespace-pre');
    expect(html).not.toContain('whitespace-pre-wrap');
    expect(html).toContain('自动换行');
    expect(html).toContain('aria-pressed="false"');
  });

  it('keeps the original toggle hidden when the event was not sent externally', () => {
    const html = render(false, false);
    expect(html).toContain('2 处命中');
    expect(html).toContain('{{OTP_abc123}}');
    expect(html).not.toContain('显示原文');
    expect(html).toContain('自动换行');
  });

  it('shows zero hits and no reveal control when nothing was redacted', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AuditEventJson
          event={event}
          redaction={{ totalHits: 0, hits: [] }}
          revealed={false}
          canReveal={false}
          onToggle={() => {}}
        />
      </MgUiProvider>,
    );
    expect(html).toContain('0 处命中');
    expect(html).toContain('Verify 482913 now');
    expect(html).not.toContain('显示原文');
    expect(html).toContain('自动换行');
  });

  it('localizes the JSON header, hit count and reveal warning in English', () => {
    const masked = render(false, true, 'en-US');
    expect(masked).toContain('Normalized event');
    expect(masked).toContain('2 hits');
    expect(masked).toContain('Placeholders are shown in place');
    expect(masked).toContain('Show original');
    expect(masked).not.toContain('482913');

    const revealed = render(true, true, 'en-US');
    expect(revealed).toContain('Original text is visible in this browser only');
    expect(revealed).toContain('Hide original');
    expect(revealed).toContain('482913');
  });
});

describe('audit normalized event JSON payload', () => {
  it('builds valid masked JSON and highlights recorded placeholders without leaking originals', () => {
    const { code, segments } = auditEventJson(event, hits, false);
    const parsed = JSON.parse(code) as AuditRecord['normalized']['event'];
    expect(parsed.content).toBe('Verify {{OTP_abc123}} now');
    expect(parsed.sender.address).toBe('{{EMAIL_def456}}');
    expect(code).not.toContain('482913');
    expect(code).not.toContain('alice@example.com');
    expect(segments.map((segment) => segment.text).join('')).toBe(code);
    expect(
      segments.filter((segment) => segment.kind === 'redacted').map((segment) => segment.text),
    ).toContain('{{OTP_abc123}}');
    expect(
      segments.filter((segment) => segment.kind === 'redacted').map((segment) => segment.text),
    ).toContain('{{EMAIL_def456}}');
  });

  it('builds valid revealed JSON and highlights restored values in place', () => {
    const { code, segments } = auditEventJson(event, hits, true);
    const parsed = JSON.parse(code) as AuditRecord['normalized']['event'];
    expect(parsed.content).toBe(contentText);
    expect(parsed.sender.address).toBe(addressText);
    expect(segments.map((segment) => segment.text).join('')).toBe(code);
    const restored = segments.filter((segment) => segment.kind === 'restored');
    expect(restored.map((segment) => segment.text)).toContain('482913');
    expect(restored.map((segment) => segment.text)).toContain(addressText);
    expect(segments.some((segment) => segment.text.includes('{{OTP_abc123}}'))).toBe(false);
  });

  it('only highlights the recorded occurrence of a repeated escaped value', () => {
    const value = '"alpha"\n';
    const repeated = { ...event, content: value.repeat(2) };
    const hit = { ...hits[0]!, start: value.length, end: value.length * 2 };
    const { code, segments } = auditEventJson(repeated, [hit], true);
    expect(JSON.parse(code)).toMatchObject({ content: repeated.content });
    expect(segments.filter((part) => part.kind === 'restored').map((part) => part.text)).toEqual([
      JSON.stringify(value).slice(1, -1),
    ]);
  });

  it('keeps highlighted JSON valid when restored values contain escaped characters', () => {
    const quoted: AuditRecord['normalized']['event'] = {
      ...event,
      content: 'Say "hi" 482913\nnext',
      sender: { address: addressText },
      metadata: {},
    };
    const quotedHits: AuditSpanHit[] = [{ ...hits[0]!, start: 9, end: 15 }];
    const { code, segments } = auditEventJson(quoted, quotedHits, true);
    expect(JSON.parse(code)).toMatchObject({ content: 'Say "hi" 482913\nnext' });
    expect(segments.map((segment) => segment.text).join('')).toBe(code);
    expect(
      segments.some((segment) => segment.kind === 'restored' && segment.text === '482913'),
    ).toBe(true);
  });
});

describe('audit redaction segments', () => {
  it('replaces the recorded span with its placeholder while masked', () => {
    expect(auditRedactionSegments(contentText, hits.slice(0, 1), false)).toEqual([
      { text: 'Verify ', kind: 'plain' },
      { text: '{{OTP_abc123}}', kind: 'redacted', tag: 'OTP' },
      { text: ' now', kind: 'plain' },
    ]);
  });

  it('keeps the original span in place and marks it as restored when revealed', () => {
    expect(auditRedactionSegments(contentText, hits.slice(0, 1), true)).toEqual([
      { text: 'Verify ', kind: 'plain' },
      { text: '482913', kind: 'restored', tag: 'OTP' },
      { text: ' now', kind: 'plain' },
    ]);
  });

  it('ignores out-of-range hits so clipped audit text still renders', () => {
    const clipped: AuditSpanHit[] = [
      { ...hits[0]!, start: 50, end: 60 },
      { ...hits[0]!, start: 7, end: 13 },
    ];
    expect(auditRedactionSegments('Verify 482913 now', clipped, false)).toEqual([
      { text: 'Verify ', kind: 'plain' },
      { text: '{{OTP_abc123}}', kind: 'redacted', tag: 'OTP' },
      { text: ' now', kind: 'plain' },
    ]);
  });

  it('masks the visible tail when a hit crosses the clipped snapshot boundary', () => {
    const crossing = auditRedactionSegments(
      contentText,
      [{ ...hits[0]!, start: 7, end: 999 }],
      false,
    );
    expect(crossing).toEqual([
      { text: 'Verify ', kind: 'plain' },
      { text: '{{OTP_abc123}}', kind: 'redacted', tag: 'OTP' },
    ]);
    expect(crossing.map((segment) => segment.text).join('')).not.toContain('482913');
  });

  it('drops raw text in masked mode when a hit span is malformed or overlaps', () => {
    const malformed = [
      auditRedactionSegments(contentText, [{ ...hits[0]!, start: -1, end: 13 }], false),
      auditRedactionSegments(
        contentText,
        [
          { ...hits[0]!, start: 0, end: 9 },
          { ...hits[0]!, start: 7, end: 13 },
        ],
        false,
      ),
      auditRedactionSegments(contentText, [{ ...hits[0]!, start: 13, end: 13 }], false),
    ];
    for (const segments of malformed) {
      const rendered = segments.map((segment) => segment.text).join('');
      expect(rendered).not.toContain('Verify');
      expect(rendered).not.toContain('482913');
      expect(rendered).toContain('{{OTP_abc123}}');
    }
  });

  it('keeps an already-redacted legacy snapshot masked instead of re-slicing it', () => {
    const legacy = 'Verify {{OTP_abc123}} now';
    const masked = auditRedactionSegments(legacy, hits.slice(0, 1), false);
    expect(masked.map((segment) => segment.text).join('')).toBe(legacy);
    expect(masked.some((segment) => segment.kind === 'redacted')).toBe(true);
    const revealed = auditRedactionSegments(legacy, hits.slice(0, 1), true);
    expect(revealed.map((segment) => segment.text).join('')).toBe(legacy);
  });
});

describe('audit detail masked payloads', () => {
  const aiOutput: AiPatch = {
    shouldNotify: true,
    urgency: 'normal',
    category: 'verification',
    title: 'Code for alice@example.com',
    summary: 'Verify 482913 now',
    keyPoints: ['alice@example.com'],
    actions: [],
    reason: '482913',
    tags: ['otp'],
  };

  it('masks the normalized event snapshot without mutating the source', () => {
    const masked = maskAuditEvent(event, hits);
    expect(masked.content).toBe('Verify {{OTP_abc123}} now');
    expect(masked.sender.address).toBe('{{EMAIL_def456}}');
    expect(masked.metadata.recipientAddress).toBe('{{EMAIL_def456}}');
    expect(masked.metadata.copies).toEqual([{ mailbox: '{{EMAIL_def456}}' }]);
    expect(masked.title).toBe('Sign in');
    expect(JSON.stringify(masked)).not.toContain('482913');
    expect(JSON.stringify(masked)).not.toContain('alice@example.com');
    expect(event.content).toBe(contentText);
    expect(event.sender.address).toBe(addressText);
  });

  it('masks restored values in the visible AI output', () => {
    const masked = maskAiOutput(aiOutput, event, hits);
    expect(masked).not.toBeNull();
    expect(masked?.summary).toBe('Verify {{OTP_abc123}} now');
    expect(masked?.title).toBe('Code for {{EMAIL_def456}}');
    expect(JSON.stringify(masked)).not.toContain('482913');
    expect(JSON.stringify(masked)).not.toContain('alice@example.com');
  });

  it('refuses to render AI output when a span cannot be resolved safely', () => {
    expect(maskAiOutput(aiOutput, event, [{ ...hits[0]!, start: 7, end: 999 }])).toBeNull();
    expect(maskAiOutput(aiOutput, event, [{ ...hits[0]!, start: -1, end: 3 }])).toBeNull();
  });
});

describe('shared code block wrapping', () => {
  function codeBlockHtml(language: string, locale: 'zh-CN' | 'en-US' = 'zh-CN') {
    const long = JSON.stringify({ payload: 'x'.repeat(200) }, null, 2);
    return renderToStaticMarkup(
      <MgUiProvider defaultLocale={locale} defaultTheme="light">
        <CodeBlock code={long} language={language} />
      </MgUiProvider>,
    );
  }

  it('keeps JSON scrollable with an accessible wrap toggle off by default', () => {
    const html = codeBlockHtml('json');
    expect(html).toContain('overflow-x-auto whitespace-pre');
    expect(html).not.toContain('whitespace-pre-wrap');
    expect(html).toContain('自动换行');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('aria-label="复制"');
  });

  it('preserves automatic wrapping for non-JSON previews without a wrap toggle', () => {
    const html = codeBlockHtml('text');
    expect(html).toContain('whitespace-pre-wrap');
    expect(html).toContain('wrap-anywhere');
    expect(html).not.toContain('overflow-x-auto');
    expect(html).not.toContain('自动换行');
    expect(html).not.toContain('aria-pressed');
  });

  it('matches JSON case-insensitively and localizes the toggle', () => {
    const html = codeBlockHtml('JSON', 'en-US');
    expect(html).toContain('Wrap lines');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('overflow-x-auto whitespace-pre');
  });
});

describe('audit original toggle', () => {
  function toggleHtml(revealed: boolean, locale: 'zh-CN' | 'en-US' = 'zh-CN') {
    return renderToStaticMarkup(
      <MgUiProvider defaultLocale={locale} defaultTheme="light">
        <AuditOriginalToggle revealed={revealed} onToggle={() => {}} />
      </MgUiProvider>,
    );
  }

  it('announces the pressed state and swaps the Chinese label', () => {
    const hidden = toggleHtml(false);
    expect(hidden).toContain('显示原文');
    expect(hidden).toContain('aria-pressed="false"');

    const shown = toggleHtml(true);
    expect(shown).toContain('隐藏原文');
    expect(shown).toContain('aria-pressed="true"');
  });

  it('uses the English labels', () => {
    expect(toggleHtml(false, 'en-US')).toContain('Show original');
    expect(toggleHtml(true, 'en-US')).toContain('Hide original');
  });
});
