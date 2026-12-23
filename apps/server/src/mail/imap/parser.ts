import { MAIL_ATTACHMENT_LIMITS, type MailAttachmentSummary } from '@mg/shared/contracts';
import { simpleParser, type ParsedMail } from 'mailparser';
import { serveTasks } from '@mg/shared/task-worker';
import { computeMailBodyHashes } from './body-hashes';
import type { MailBodyHashes } from '@mg/shared';
import { normalizeAttachmentSummary } from './structure';

export interface ParseRequest {
  source: Uint8Array;
  maxChars: number;
}

export interface TruncatedBody {
  content: string;
  truncated: boolean;
  originalLength: number;
}

export function truncateMailBody(text: string, maxChars: number): TruncatedBody {
  const normalized = text.trim();
  return {
    content: normalized.slice(0, maxChars),
    truncated: normalized.length > maxChars,
    originalLength: normalized.length,
  };
}

export interface ParsedMailSummary {
  subject: string;
  body: TruncatedBody;
  bodyHashes: MailBodyHashes;
  fromName: string | null;
  fromAddress: string | null;
  toName: string | null;
  toAddress: string | null;
  date: Date | null;
  messageId: string | null;
  attachmentCount: number;
  attachments: MailAttachmentSummary[];
}

const HTML_ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

const HTML_ANCHOR_RE =
  /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))[^>]*>([\s\S]*?)<\/a>/gi;

function decodeHtmlEntities(value: string): string {
  return value.replace(/&[a-z#0-9]+;/gi, (entity) => {
    const lower = entity.toLowerCase();
    if (lower in HTML_ENTITIES) return HTML_ENTITIES[lower] ?? ' ';
    if (lower.startsWith('&#x')) {
      const code = Number.parseInt(lower.slice(3, -1), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : ' ';
    }
    if (lower.startsWith('&#')) {
      const code = Number.parseInt(lower.slice(2, -1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : ' ';
    }
    return ' ';
  });
}

function extractAnchors(html: string, sentinelPrefix: string): { html: string; anchors: string[] } {
  const anchors: string[] = [];
  const replaced = html.replace(
    HTML_ANCHOR_RE,
    (
      _full,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined,
      bare: string | undefined,
      innerHtml: string,
    ) => {
      const rawHref = (doubleQuoted ?? singleQuoted ?? bare ?? '').trim();
      const href = decodeHtmlEntities(rawHref).trim();
      const visibleText = decodeHtmlEntities(innerHtml.replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
      let output: string;
      if (!/^https?:\/\/\S+$/i.test(href)) {
        output = visibleText;
      } else if (visibleText.length === 0) {
        output = '';
      } else if (visibleText === href || visibleText.includes(href)) {
        output = visibleText;
      } else {
        output = `${visibleText}: ${href}`;
      }
      const token = `${sentinelPrefix}${anchors.length}__`;
      anchors.push(output);
      return token;
    },
  );
  return { html: replaced, anchors };
}

/**
 * Minimal HTML-to-text fallback used only when a message has no plain-text part.
 * Keeps the parser dependency-free and deterministic while preserving http(s) anchor targets.
 */
export function htmlToPlainText(html: string): string {
  const withoutScripts = html.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  let sentinelPrefix = 'MGANCHOR';
  while (withoutScripts.includes(sentinelPrefix)) sentinelPrefix += 'X';
  const { html: withPlaceholders, anchors } = extractAnchors(withoutScripts, sentinelPrefix);
  const sentinelRe = new RegExp(`${sentinelPrefix}(\\d+)__`, 'g');
  return decodeHtmlEntities(
    withPlaceholders
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(sentinelRe, (_m, idx: string) => anchors[Number(idx)] ?? '')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

type AddressSource = ParsedMail['from'] | ParsedMail['to'];

function readFirstAddress(source: AddressSource): {
  name: string | null;
  address: string | null;
} {
  const firstObject = Array.isArray(source) ? source[0] : source;
  const first = firstObject?.value[0];
  return {
    name: first?.name?.trim() ? first.name.trim() : null,
    address: first?.address?.trim() ? first.address.trim() : null,
  };
}

async function parseMailSource({ source, maxChars }: ParseRequest): Promise<ParsedMailSummary> {
  const parsed = await simpleParser(
    Buffer.from(source.buffer, source.byteOffset, source.byteLength),
  );
  const sender = readFirstAddress(parsed.from);
  const recipient = readFirstAddress(parsed.to);
  const text = parsed.text?.trim() ? parsed.text : parsed.html ? htmlToPlainText(parsed.html) : '';

  const attachments: MailAttachmentSummary[] = parsed.attachments
    .slice(0, MAIL_ATTACHMENT_LIMITS.maxSummaries)
    .map((attachment) =>
      normalizeAttachmentSummary({
        filename: attachment.filename,
        contentType: attachment.contentType,
        size: attachment.size,
      }),
    );

  return {
    subject: parsed.subject?.trim() ?? '',
    body: truncateMailBody(text, maxChars),
    bodyHashes: computeMailBodyHashes(text),
    fromName: sender.name,
    fromAddress: sender.address,
    toName: recipient.name,
    toAddress: recipient.address,
    date: parsed.date ?? null,
    messageId: parsed.messageId?.trim() ?? null,
    attachmentCount: parsed.attachments.length,
    attachments,
  };
}

serveTasks(parseMailSource);
