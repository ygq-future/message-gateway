import { describe, expect, it } from 'bun:test';
import { simpleParser } from 'mailparser';
import { extractMailBodyText, htmlToPlainText } from '../../../src/mail/imap/parser';

describe('htmlToPlainText', () => {
  it('preserves http(s) anchor hrefs as Markdown links with single HTML-entity decoding', () => {
    const html = [
      '<p>请点击 <a href="https://auth.example.org/confirm?id=abc&amp;ref=mail&amp;copy=1"><span>确认邮箱</span></a></p>',
      '<p>备用地址：<a href="https://example.org/raw">https://example.org/raw</a></p>',
      '<p><a href="https://track.example.org/pixel.gif"><img src="https://track.example.org/pixel.gif" alt="" /></a></p>',
      '<p><a href="mailto:support@example.org">联系客服</a> | <a href="javascript:void(0)">忽略</a></p>',
    ].join('');

    const text = htmlToPlainText(html);
    expect(text).toContain('[确认邮箱](https://auth.example.org/confirm?id=abc&ref=mail&copy=1)');
    expect(text).not.toContain('&amp;');
    expect(text).not.toContain('©');
    expect(text).toContain('备用地址：https://example.org/raw');
    expect(text).not.toContain('[https://example.org/raw](https://example.org/raw)');
    expect(text).not.toContain('track.example.org');
    expect(text).toContain('联系客服 | 忽略');
    expect(text).not.toContain('mailto:');
    expect(text).not.toContain('javascript:');
  });

  it('supports single-quoted and unquoted href attributes', () => {
    const text = htmlToPlainText(
      `<p><a href='https://a.example.org/1'>一</a> <a href=https://b.example.org/2>二</a></p>`,
    );
    expect(text).toBe('[一](https://a.example.org/1) [二](https://b.example.org/2)');
  });

  it('strips hidden preheaders, logo/icon images, MSO comments, and duplicate button links in security mail', async () => {
    const rawHtml = [
      'From: Meta <notification@email.meta.com>',
      'Subject: 你刚刚是否通过新设备登录了？',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<div style="display:none;max-height:0;overflow:hidden">如果不是你本人，请告诉我们。&zwnj;&nbsp;</div>',
      '<a href="https://meta.com"><img src="https://facebook.com/images/brand_portal/meta_logo.png" alt="Meta" width="120" height="60" /></a>',
      '<p>你好：有人刚刚登录了你的 Meta 账户。</p>',
      '<table>',
      '<tr><td><img src="https://static.xx.fbcdn.net/rsrc.php/v4/yv/r/Ex0lzmRjS_r.png" width="16" height="16" /></td><td>2026年12月24日 09:42</td></tr>',
      '<tr><td><img src="https://static.xx.fbcdn.net/rsrc.php/v4/y2/r/C2IGCycx6ft.png" width="16" height="16" /></td><td>HONG KONG 香港附近</td></tr>',
      '<tr><td><img src="https://static.xx.fbcdn.net/rsrc.php/v4/yS/r/R6WdQUvFKSB.png" width="16" height="16" /></td><td>Chrome, Windows</td></tr>',
      '</table>',
      '<ul><li>sheepyu0618 (Instagram)</li><li><a href="mailto:user@example.com">user@example.com</a> (AI、设备及其他)</li></ul>',
      '<!--[if mso]><a href="https://auth.meta.com/forgot_password/">这不是我</a><![endif]-->',
      '<p><a href="https://auth.meta.com/forgot_password/">这不是我</a></p>',
      '<p><a href="https://auth.meta.com/forgot_password/">https://auth.meta.com/forgot_password/</a></p>',
      '<p>这封邮件已按你的请求发送到 <a href="mailto:user@example.com">user@example.com</a>。</p>',
    ].join('\r\n');

    const parsed = await simpleParser(Buffer.from(rawHtml, 'utf8'), { skipHtmlToText: true });
    const text = extractMailBodyText(parsed);

    expect(text).not.toContain('如果不是你本人，请告诉我们。');
    expect(text).not.toContain('.png');
    expect(text).not.toContain('meta_logo');
    expect(text).not.toContain('fbcdn.net');
    expect(text).toContain('2026年12月24日 09:42\nHONG KONG 香港附近\nChrome, Windows');
    expect(text).toContain('- sheepyu0618 (Instagram)');
    expect(text).toContain('- user@example.com (AI、设备及其他)');
    expect(text).toContain('[这不是我](https://auth.meta.com/forgot_password/)');
    expect(text.match(/forgot_password/g)).toHaveLength(1);
    expect(text).toContain('这封邮件已按你的请求发送到 user@example.com。');
    expect(text).not.toContain('[user@example.com]');
  });

  it('prefers HTML over plain text in multipart/alternative so inline issue and image links stay attached', async () => {
    const boundary = 'gh-boundary';
    const rawMultipart = [
      'From: Hollow <notifications@github.com>',
      'Subject: [ygq-future/cpa-workbuddy] Issue #20',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Hollow288 created an issue (ygq-future/cpa-workbuddy#20)',
      'Body without inline link.',
      `--${boundary}`,
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p><img src="https://avatars.githubusercontent.com/u/1?s=40" width="20" height="20" alt="avatar" /> <b>Hollow288</b> created an issue (<a href="https://github.com/ygq-future/cpa-workbuddy/issues/20">ygq-future/cpa-workbuddy#20</a>)</p>',
      '<p>这个账号搜索框会触发自动填充。</p>',
      '<p><a href="https://github.com/user-attachments/assets/abc-123">Image: image (view on web)</a></p>',
      `--${boundary}--`,
    ].join('\r\n');

    const parsed = await simpleParser(Buffer.from(rawMultipart, 'utf8'), { skipHtmlToText: true });
    const text = extractMailBodyText(parsed);

    expect(text).toContain(
      '[ygq-future/cpa-workbuddy#20](https://github.com/ygq-future/cpa-workbuddy/issues/20)',
    );
    expect(text).toContain(
      '[Image: image (view on web)](https://github.com/user-attachments/assets/abc-123)',
    );
    expect(text).not.toContain('avatars.githubusercontent.com');
  });
});
