import { describe, expect, it } from 'bun:test';
import { htmlToPlainText } from '../../../src/mail/imap/parser';

describe('htmlToPlainText', () => {
  it('preserves http(s) anchor hrefs with single HTML-entity decoding', () => {
    const html = [
      '<p>请点击 <a href="https://auth.example.org/confirm?id=abc&amp;ref=mail&amp;copy=1"><span>确认邮箱</span></a></p>',
      '<p>备用地址：<a href="https://example.org/raw">https://example.org/raw</a></p>',
      '<p><a href="https://track.example.org/pixel.gif"><img src="https://track.example.org/pixel.gif" alt="" /></a></p>',
      '<p><a href="mailto:support@example.org">联系客服</a> | <a href="javascript:void(0)">忽略</a></p>',
    ].join('');

    const text = htmlToPlainText(html);
    expect(text).toContain('确认邮箱: https://auth.example.org/confirm?id=abc&ref=mail&copy=1');
    expect(text).not.toContain('&amp;');
    expect(text).not.toContain('©');
    expect(text).toContain('备用地址：https://example.org/raw');
    expect(text).not.toContain('https://example.org/raw: https://example.org/raw');
    expect(text).not.toContain('track.example.org');
    expect(text).toContain('联系客服 | 忽略');
    expect(text).not.toContain('mailto:');
    expect(text).not.toContain('javascript:');
  });

  it('supports single-quoted and unquoted href attributes', () => {
    const text = htmlToPlainText(
      `<p><a href='https://a.example.org/1'>一</a> <a href=https://b.example.org/2>二</a></p>`,
    );
    expect(text).toBe('一: https://a.example.org/1 二: https://b.example.org/2');
  });
});
