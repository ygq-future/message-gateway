import { describe, expect, it } from 'bun:test';
import type { MessageStructureObject } from 'imapflow';
import { simpleParser } from 'mailparser';
import {
  extractSelectiveEnvelope,
  inspectBodyStructure,
  selectBodyPartsForFetch,
  synthesizeTextMimeSource,
} from '../../../src/mail/imap/structure';

describe('IMAP BODYSTRUCTURE inspection and MIME synthesis', () => {
  it('selects text/plain and text/html while recording attachments and ignoring inline CID logos', () => {
    const structure: MessageStructureObject = {
      type: 'multipart/mixed',
      childNodes: [
        {
          type: 'multipart/related',
          childNodes: [
            {
              type: 'multipart/alternative',
              childNodes: [
                {
                  part: '1.1.1',
                  type: 'text/plain',
                  parameters: { charset: 'utf-8' },
                  encoding: 'quoted-printable',
                  size: 512,
                },
                {
                  part: '1.1.2',
                  type: 'text/html',
                  parameters: { charset: 'utf-8' },
                  encoding: 'base64',
                  size: 1024,
                },
              ],
            },
            {
              part: '1.2',
              type: 'image/png',
              disposition: 'inline',
              dispositionParameters: { filename: 'logo.png' },
              encoding: 'base64',
              size: 8000,
            },
          ],
        },
        {
          part: '2',
          type: 'application/pdf',
          disposition: 'attachment',
          dispositionParameters: { filename: 'invoice-2026.pdf' },
          encoding: 'base64',
          size: 4_000_000,
        },
        {
          part: '3',
          type: 'text/plain',
          disposition: 'attachment',
          dispositionParameters: { filename: 'debug.log' },
          encoding: '7bit',
          size: 2048,
        },
      ],
    };

    const plan = inspectBodyStructure(structure);
    expect(plan.hasNonTextParts).toBe(true);
    expect(plan.plainPart).toMatchObject({ part: '1.1.1', type: 'text/plain', charset: 'utf-8' });
    expect(plan.htmlPart).toMatchObject({ part: '1.1.2', type: 'text/html', charset: 'utf-8' });
    // Explicit attachments (including text/plain attachment) are listed; inline CID logo is excluded.
    expect(plan.attachments).toEqual([
      { filename: 'invoice-2026.pdf', contentType: 'application/pdf', size: 3_000_000 },
      { filename: 'debug.log', contentType: 'text/plain', size: 2048 },
    ]);
  });

  it('handles single-part text messages and inline non-image documents', () => {
    const plainOnly = inspectBodyStructure({
      type: 'text/plain',
      parameters: { charset: 'utf-8' },
      size: 200,
    });
    expect(plainOnly.hasNonTextParts).toBe(false);
    expect(plainOnly.plainPart?.part).toBe('1');
    expect(plainOnly.attachments).toEqual([]);

    const inlinePdf = inspectBodyStructure({
      type: 'multipart/mixed',
      childNodes: [
        {
          part: '1',
          type: 'application/pdf',
          disposition: 'inline',
          parameters: { name: 'statement.pdf' },
          encoding: 'base64',
          size: 800,
        },
      ],
    });
    expect(inlinePdf.plainPart).toBeNull();
    expect(inlinePdf.htmlPart).toBeNull();
    expect(inlinePdf.attachments).toEqual([
      { filename: 'statement.pdf', contentType: 'application/pdf', size: 600 },
    ]);
    expect(selectBodyPartsForFetch(inlinePdf, 1024)).toEqual({ kind: 'no_text' });
  });

  it('respects maxMessageBytes when selecting body parts and falls back to plain when combined exceeds cap', () => {
    const plan = inspectBodyStructure({
      type: 'multipart/alternative',
      childNodes: [
        { part: '1', type: 'text/plain', size: 600 },
        { part: '2', type: 'text/html', size: 700 },
      ],
    });

    expect(selectBodyPartsForFetch(plan, 2000)).toMatchObject({
      kind: 'fetch',
      parts: [{ part: '1' }, { part: '2' }],
    });
    expect(selectBodyPartsForFetch(plan, 1000)).toMatchObject({
      kind: 'fetch',
      parts: [{ part: '1' }],
    });
    expect(selectBodyPartsForFetch(plan, 500)).toEqual({ kind: 'oversized' });
  });

  it('synthesizes RFC 5322 MIME buffers decoded accurately by mailparser across base64 and HTML fallback', async () => {
    const plainContent = Buffer.from('   \n  ', 'utf8');
    const htmlContent = Buffer.from(
      Buffer.from('<p>您的 <b>5月账单</b> 已生成</p>', 'utf8').toString('base64'),
      'ascii',
    );
    const source = synthesizeTextMimeSource([
      {
        part: { part: '1.1', type: 'text/plain', charset: 'utf-8', encoding: '8bit', size: 6 },
        content: plainContent,
      },
      {
        part: {
          part: '1.2',
          type: 'text/html',
          charset: 'utf-8',
          encoding: 'base64',
          size: htmlContent.byteLength,
        },
        content: htmlContent,
      },
    ]);

    const parsed = await simpleParser(source);
    expect(parsed.text?.trim() ?? '').toBe('');
    expect(parsed.html).toContain('5月账单');
  });

  it('extracts normalized fields from IMAP ENVELOPE', () => {
    const env = extractSelectiveEnvelope({
      subject: '  五月发票  ',
      from: [{ name: '财务部', address: 'billing@example.com' }],
      to: [{ name: 'Alice', address: 'alice@example.com' }],
      date: new Date('2026-12-23T08:00:00.000Z'),
      messageId: ' <inv-1@example.com> ',
    });
    expect(env).toEqual({
      subject: '五月发票',
      fromName: '财务部',
      fromAddress: 'billing@example.com',
      toName: 'Alice',
      toAddress: 'alice@example.com',
      date: new Date('2026-12-23T08:00:00.000Z'),
      messageId: '<inv-1@example.com>',
    });
  });

  it('treats message/rfc822 with childNodes and named non-inline text parts as attachments instead of body', () => {
    const structure: MessageStructureObject = {
      type: 'multipart/mixed',
      childNodes: [
        {
          part: '1',
          type: 'text/html',
          parameters: { charset: 'utf-8' },
          size: 300,
        },
        {
          part: '2',
          type: 'text/plain',
          parameters: { name: 'report.txt', charset: 'utf-8' },
          encoding: '7bit',
          size: 1200,
        },
        {
          part: '3',
          type: 'message/rfc822',
          size: 4096,
          childNodes: [
            {
              part: '3.1',
              type: 'text/plain',
              size: 500,
            },
            {
              part: '3.2',
              type: 'application/pdf',
              disposition: 'attachment',
              dispositionParameters: { filename: 'inner-secret.pdf' },
              size: 2000,
            },
          ],
        },
      ],
    };

    const plan = inspectBodyStructure(structure);
    expect(plan.plainPart).toBeNull();
    expect(plan.htmlPart?.part).toBe('1');
    expect(plan.attachmentCount).toBe(2);
    expect(plan.attachments).toEqual([
      { filename: 'report.txt', contentType: 'text/plain', size: 1200 },
      { filename: 'message.eml', contentType: 'message/rfc822', size: 4096 },
    ]);
  });

  it('tracks untruncated attachmentCount when a message has more than 50 attachments', () => {
    const childNodes: MessageStructureObject[] = Array.from({ length: 55 }, (_, i) => ({
      part: String(i + 1),
      type: 'application/octet-stream',
      disposition: 'attachment',
      dispositionParameters: { filename: `file-${i + 1}.bin` },
      size: 100,
    }));
    const plan = inspectBodyStructure({ type: 'multipart/mixed', childNodes });
    expect(plan.attachmentCount).toBe(55);
    expect(plan.attachments).toHaveLength(50);
  });
});
