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
  '&apos;': "'",
  '&#39;': "'",
  '&mdash;': '—',
  '&ndash;': '–',
  '&hellip;': '…',
  '&bull;': '•',
  '&middot;': '·',
  '&lsquo;': '‘',
  '&rsquo;': '’',
  '&ldquo;': '“',
  '&rdquo;': '”',
  '&laquo;': '«',
  '&raquo;': '»',
  '&copy;': '©',
  '&reg;': '®',
  '&zwnj;': '',
  '&zwj;': '',
  '&shy;': '',
};

const ZERO_WIDTH_FILLER_RE = /(?:\u034f|\u200b|\u200c|\u200d|\ufeff|\u00ad)/g;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const NON_CONTENT_BLOCK_RE =
  /<(script|style|head|title|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1>/gi;
const HIDDEN_TAG_OPEN_RE = /<([a-z][a-z0-9-]*)\b([^>]*)>/gi;
const HTML_ANCHOR_RE =
  /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))[^>]*>([\s\S]*?)<\/a>/gi;
const HTML_IMG_TAG_RE = /<img\b([^>]*)>/gi;
const DECORATIVE_IMAGE_ALT_RE = /^(?:logo|icon|avatar|badge|spacer|pixel|tracking|banner)$/i;
const DECORATIVE_IMAGE_SRC_RE =
  /(?:logo|icon|favicon|avatar|badge|spacer|pixel|sprite|rsrc\.php|brand_portal)/i;
const TRACKING_OR_STATIC_ASSET_URL_RE =
  /\.(?:gif|ico|svg)(?:[?#]|$)|\/(?:rsrc\.php|pixel|spacer|open|track|beacon)\b/i;

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&[a-z#0-9]+;/gi, (entity) => {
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
    })
    .replace(ZERO_WIDTH_FILLER_RE, '');
}

function readHtmlAttribute(attrs: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>"']+))`, 'i');
  const match = re.exec(attrs);
  if (!match) return undefined;
  return match[1] ?? match[2] ?? match[3];
}

function isHiddenElementAttrs(attrs: string): boolean {
  if (/(?:^|\s)hidden(?:\s*=|\s|$)/i.test(attrs)) return true;
  const style = readHtmlAttribute(attrs, 'style');
  if (!style) return false;
  if (
    /(?:^|;)\s*display\s*:\s*none\b/i.test(style) ||
    /(?:^|;)\s*visibility\s*:\s*hidden\b/i.test(style) ||
    /(?:^|;)\s*mso-hide\s*:\s*all\b/i.test(style) ||
    /(?:^|;)\s*opacity\s*:\s*0(?:\.0+)?\s*(?:;|$)/i.test(style) ||
    /(?:^|;)\s*font-size\s*:\s*0(?:px|pt|em|rem|%)?\s*(?:;|$)/i.test(style)
  ) {
    return true;
  }
  return (
    /(?:^|;)\s*max-height\s*:\s*0(?:px)?\s*(?:;|$)/i.test(style) &&
    /(?:^|;)\s*overflow\s*:\s*hidden\b/i.test(style)
  );
}

/** Removes email preheader and visually hidden blocks using balanced tag scanning. */
function stripHiddenElements(html: string): string {
  let output = '';
  let cursor = 0;
  HIDDEN_TAG_OPEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HIDDEN_TAG_OPEN_RE.exec(html)) !== null) {
    const start = match.index;
    if (start < cursor) continue;
    const tag = match[1]!.toLowerCase();
    const attrs = match[2] ?? '';
    if (!isHiddenElementAttrs(attrs)) continue;

    output += html.slice(cursor, start);
    const openEnd = start + match[0].length;
    if (match[0].endsWith('/>') || /^(?:img|br|hr|input|meta|link)$/.test(tag)) {
      cursor = openEnd;
      continue;
    }

    const tagTokenRe = new RegExp(`<(\\/)?${tag}\\b[^>]*>`, 'gi');
    tagTokenRe.lastIndex = openEnd;
    let depth = 1;
    let end = html.length;
    let token: RegExpExecArray | null;
    while ((token = tagTokenRe.exec(html)) !== null) {
      if (token[1]) {
        depth -= 1;
        if (depth === 0) {
          end = token.index + token[0].length;
          break;
        }
      } else if (!token[0].endsWith('/>')) {
        depth += 1;
      }
    }
    cursor = end;
    HIDDEN_TAG_OPEN_RE.lastIndex = cursor;
  }
  return cursor === 0 ? html : output + html.slice(cursor);
}

function encodeMarkdownLinkUrl(url: string): string {
  return url
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/ /g, '%20')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E');
}

function escapeMarkdownLinkLabel(label: string): string {
  return label.replace(/([[\]])/g, '\\$1');
}

function extractLinkedImageAlt(innerHtml: string, href: string): string {
  if (TRACKING_OR_STATIC_ASSET_URL_RE.test(href)) return '';
  HTML_IMG_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HTML_IMG_TAG_RE.exec(innerHtml)) !== null) {
    const attrs = match[1] ?? '';
    const src = decodeHtmlEntities(readHtmlAttribute(attrs, 'src') ?? '').trim();
    if (src && !/\/user-attachments\//i.test(src) && DECORATIVE_IMAGE_SRC_RE.test(src)) continue;
    const alt = decodeHtmlEntities(readHtmlAttribute(attrs, 'alt') ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!alt || DECORATIVE_IMAGE_ALT_RE.test(alt)) continue;
    const width = Number.parseInt(readHtmlAttribute(attrs, 'width') ?? '', 10);
    const height = Number.parseInt(readHtmlAttribute(attrs, 'height') ?? '', 10);
    if ((Number.isFinite(width) && width <= 48) || (Number.isFinite(height) && height <= 48)) {
      continue;
    }
    return alt;
  }
  return '';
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
      } else {
        const label = visibleText.length > 0 ? visibleText : extractLinkedImageAlt(innerHtml, href);
        if (label.length === 0) {
          output = '';
        } else if (label === href || label.includes(href)) {
          output = label;
        } else {
          output = `[${escapeMarkdownLinkLabel(label)}](${encodeMarkdownLinkUrl(href)})`;
        }
      }
      const token = `${sentinelPrefix}${anchors.length}__`;
      anchors.push(output);
      return token;
    },
  );
  return { html: replaced, anchors };
}

function deduplicateAdjacentLinks(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let prevUrl: string | null = null;
  let prevNonEmptyLine = '';
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0) {
      out.push('');
      continue;
    }
    const bareUrlMatch = /^\[?(https?:\/\/[^\s\]]+)\]?$/i.exec(line);
    const singleMdLinkMatch = /^\[[^\]]+\]\((https?:\/\/[^\s)]+)\)$/i.exec(line);
    const lineUrl = bareUrlMatch?.[1] ?? singleMdLinkMatch?.[1] ?? null;
    if (bareUrlMatch && prevUrl && bareUrlMatch[1] === prevUrl) {
      continue;
    }
    if (
      singleMdLinkMatch &&
      prevUrl &&
      singleMdLinkMatch[1] === prevUrl &&
      prevNonEmptyLine === line
    ) {
      continue;
    }
    out.push(line);
    prevNonEmptyLine = line;
    if (lineUrl) {
      prevUrl = lineUrl;
    } else {
      const embedded = /\((https?:\/\/[^\s)]+)\)/i.exec(line) ?? /(https?:\/\/\S+)/i.exec(line);
      prevUrl = embedded?.[1] ?? null;
    }
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Converts HTML email bodies into clean Markdown-friendly text that closely mirrors how mail
 * clients display the message: strips comments, hidden preheaders, scripts/styles, and decorative
 * images while preserving list/table row breaks and http(s) links as Markdown `[label](url)`.
 */
export function htmlToPlainText(html: string): string {
  const cleaned = stripHiddenElements(
    html.replace(HTML_COMMENT_RE, ' ').replace(NON_CONTENT_BLOCK_RE, ' '),
  );
  let sentinelPrefix = 'MGANCHOR';
  while (cleaned.includes(sentinelPrefix)) sentinelPrefix += 'X';
  const { html: withPlaceholders, anchors } = extractAnchors(cleaned, sentinelPrefix);
  const sentinelRe = new RegExp(`${sentinelPrefix}(\\d+)__`, 'g');
  // In HTML source, raw newlines outside <pre> are ordinary whitespace; collapsing them before
  // inserting structural breaks keeps pretty-printed <tr>/<li> rows contiguous instead of double-spaced.
  const collapsedSourceBreaks = withPlaceholders.replace(
    /<pre\b[^>]*>[\s\S]*?<\/pre>|[\r\n]+/gi,
    (match) => (match.startsWith('<') ? match : ' '),
  );
  const structured = decodeHtmlEntities(
    collapsedSourceBreaks
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<hr\b[^>]*\/?>/gi, '\n\n')
      .replace(/<li\b[^>]*>/gi, '\n- ')
      .replace(/<\/(p|h[1-6]|ul|ol|table)>/gi, '\n\n')
      .replace(/<\/(div|li|tr|blockquote|section|article|header|footer)>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(sentinelRe, (_m, idx: string) => anchors[Number(idx)] ?? '')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/^- $/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return deduplicateAdjacentLinks(structured);
}

/** Prefers sanitized HTML rendering when available so links and layout match the mail client. */
export function extractMailBodyText(parsed: Pick<ParsedMail, 'text' | 'html'>): string {
  const htmlText =
    typeof parsed.html === 'string' && parsed.html.trim() ? htmlToPlainText(parsed.html) : '';
  if (htmlText.length > 0) return htmlText;
  return parsed.text?.trim() ? parsed.text : '';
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
    { skipHtmlToText: true },
  );
  const sender = readFirstAddress(parsed.from);
  const recipient = readFirstAddress(parsed.to);
  const text = extractMailBodyText(parsed);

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
