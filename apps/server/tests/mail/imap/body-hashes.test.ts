import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  computeMailBodyHashes,
  normalizeMailBody,
  stripForwardedHeaderBlocks,
} from '../../../src/mail/imap/body-hashes';

function digest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('mail body hashes', () => {
  it('returns all four keys for ordinary mail and reuses digests when nothing is stripped', () => {
    const text = 'Your verification code is 123456.\n';
    const normalized = 'Your verification code is 123456.';
    expect(computeMailBodyHashes(text)).toEqual({
      exact: digest(text),
      normalized: digest(normalized),
      exactUnquoted: digest(text),
      normalizedUnquoted: digest(normalized),
    });
  });

  it('normalizes line endings, whitespace runs and blank line runs', () => {
    expect(normalizeMailBody('  first\r\n\r\n\r\n\tsecond   value  \r\n')).toBe(
      'first\n\nsecond value',
    );
  });

  it('strips an English forwarded header block and matches the plain body', () => {
    const body = 'Your verification code is 123456.';
    const forwarded = [
      '---------- Forwarded message ---------',
      'From: Google <no-reply@google.com>',
      'Date: Mon, 1 Jan 2026 10:00:00 +0800',
      'Subject: Your verification code',
      'To: me@163.com',
      '',
      body,
    ].join('\r\n');
    const plain = computeMailBodyHashes(body);
    const hashes = computeMailBodyHashes(forwarded);
    expect(stripForwardedHeaderBlocks(forwarded)).toBe(body);
    expect(hashes.exactUnquoted).toBe(plain.exact);
    expect(hashes.normalizedUnquoted).toBe(plain.normalized);
    expect(hashes.exact).not.toBe(plain.exact);
  });

  it('strips a Chinese forwarded header block and matches the plain body', () => {
    const body = '您的验证码是 123456。';
    const forwarded = [
      '------------------ 原始邮件 ------------------',
      '发件人: Google <no-reply@google.com>',
      '发送时间: 2026年1月1日 10:00',
      '收件人: me@qq.com',
      '主题: 您的验证码',
      '',
      body,
    ].join('\n');
    expect(computeMailBodyHashes(forwarded).normalizedUnquoted).toBe(
      computeMailBodyHashes(body).normalized,
    );
  });

  it('leaves ordinary reply quotes untouched', () => {
    const reply = ['On Mon, Jan 1, 2026, X wrote:', '> old content', 'new content'].join('\n');
    expect(stripForwardedHeaderBlocks(reply)).toBe(reply);
    const hashes = computeMailBodyHashes(reply);
    expect(hashes.exactUnquoted).toBe(hashes.exact);
    expect(hashes.normalizedUnquoted).toBe(hashes.normalized);
  });

  it('skips empty bodies and omits unquoted keys when stripping leaves nothing', () => {
    expect(computeMailBodyHashes('')).toEqual({});
    expect(computeMailBodyHashes(' \r\n\t ')).toEqual({});

    const headersOnly = ['---------- Forwarded message ---------', 'From: a@example.com', ''].join(
      '\n',
    );
    expect(computeMailBodyHashes(headersOnly)).toEqual({
      exact: digest(headersOnly),
      normalized: digest(normalizeMailBody(headersOnly)),
    });
  });
});
