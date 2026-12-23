import type { CanonicalEvent } from '@mg/shared';
import { DELIVERY_LIMITS, type MailAttachmentSummary, type PushLocale } from '@mg/shared/contracts';
import { isUnrelatedLink, messageUrls } from '../ai/restore';
import type { AiUrgency } from '../ai/types';

export interface PushStrings {
  urgency: Record<AiUrgency, string>;
  actions: string;
  original: string;
  noSubject: string;
  sender: string;
  recipient: string;
  mailbox: string;
  attachments: string;
  openLink: string;
  confirmLink: string;
  resetPasswordLink: string;
  signInLink: string;
  acceptInviteLink: string;
}

const PUSH_STRINGS: Record<PushLocale, PushStrings> = {
  'zh-CN': {
    urgency: { critical: '紧急', high: '重要', normal: '普通', low: '低优先级' },
    actions: '建议操作',
    original: '原文',
    noSubject: '(无主题)',
    sender: '发件人',
    recipient: '收件人',
    mailbox: '来源',
    attachments: '附件',
    openLink: '打开链接',
    confirmLink: '确认验证',
    resetPasswordLink: '重置密码',
    signInLink: '登录链接',
    acceptInviteLink: '接受邀请',
  },
  'en-US': {
    urgency: { critical: 'Critical', high: 'Important', normal: 'Normal', low: 'Low priority' },
    actions: 'Suggested actions',
    original: 'Original',
    noSubject: '(no subject)',
    sender: 'From',
    recipient: 'To',
    mailbox: 'Source',
    attachments: 'Attachments',
    openLink: 'Open link',
    confirmLink: 'Verify & confirm',
    resetPasswordLink: 'Reset password',
    signInLink: 'Sign in',
    acceptInviteLink: 'Accept invitation',
  },
};

const ORIGINAL_LONG_URL_THRESHOLD = 60;
const RESET_PASSWORD_URL_RE = /reset[-_]?password|set[-_]?password|重置密码|重设密码/i;
const ACCEPT_INVITE_URL_RE = /accept[-_]?invit|邀请/i;
const SIGN_IN_URL_RE = /sign[-_\s]?in|log[-_\s]?in|magic[-_]?link|登录/i;
const CONFIRM_URL_RE = /confirm|verif|activat|validat|确认|验证|激活|绑定/i;

/**
 * Escapes every character that can open Markdown syntax (links, images, emphasis, code, HTML) so
 * AI output and sender metadata can never forge a deceptive link. Applied to untrusted text only:
 * the original message body stays verbatim to preserve legacy rendering.
 *
 * Bare URLs are additionally broken with a zero-width space after the scheme, because Telegram and
 * QQ auto-link `http://…`/`www.…` even when the surrounding Markdown is escaped.
 */
const MARKDOWN_SPECIALS = /([\\`*_[\]<>#|~])/g;
const AUTOLINK_SCHEME = /(https?|ftp):\/\//gi;
const AUTOLINK_WWW = /\bwww\./gi;

const NBSP_ENTITY_RE = /&(?:nbsp|#160|#x0*a0);|\u00a0/gi;
const FENCE_LINE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const LIST_ITEM_RE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
const INDENTED_CODE_LINE_RE = /^(?:[ \t]*\t|[ ]{4,})/;

export function stringsFor(locale: PushLocale | undefined): PushStrings {
  return (locale ? PUSH_STRINGS[locale] : undefined) ?? PUSH_STRINGS['zh-CN'];
}

export function escapeMarkdown(value: string): string {
  return value
    .replace(MARKDOWN_SPECIALS, '\\$1')
    .replace(AUTOLINK_SCHEME, '$1:\u200B//')
    .replace(AUTOLINK_WWW, 'www.\u200B');
}

function escapeMarkdownLinkUrl(url: string): string {
  return url
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/ /g, '%20')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E');
}

function linkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function linkLabelForUrl(url: string, locale: PushLocale | undefined, contextText = ''): string {
  const strings = stringsFor(locale);
  const pathAndQuery = url.replace(/^https?:\/\/[^/?#]+/i, '');
  const isGeneric = isUnrelatedLink(pathAndQuery, contextText);
  const probe = `${pathAndQuery}\n${contextText}`;
  let action = strings.openLink;
  if (!isGeneric) {
    if (RESET_PASSWORD_URL_RE.test(probe)) action = strings.resetPasswordLink;
    else if (ACCEPT_INVITE_URL_RE.test(probe)) action = strings.acceptInviteLink;
    else if (SIGN_IN_URL_RE.test(probe)) action = strings.signInLink;
    else if (CONFIRM_URL_RE.test(probe)) action = strings.confirmLink;
  }
  const host = linkHost(url);
  return host.length > 0 ? `${action} · ${host}` : action;
}

function contextBeforeInlineUrl(text: string, urlStart: number): string {
  const lineStart = text.lastIndexOf('\n', urlStart - 1) + 1;
  return text
    .slice(lineStart, urlStart)
    .replace(/^.*https?:\/\/\S*/i, '')
    .trim()
    .slice(-120);
}

function formatMarkdownLink(url: string, locale: PushLocale | undefined, contextText = ''): string {
  const label = escapeMarkdown(linkLabelForUrl(url, locale, contextText));
  return `[${label}](${escapeMarkdownLinkUrl(url)})`;
}

function isInsideExistingMarkdownLink(text: string, urlStart: number, urlEnd: number): boolean {
  if (urlStart >= 2 && text.slice(urlStart - 2, urlStart) === '](') return true;
  if (urlStart >= 1 && text[urlStart - 1] === '<' && text[urlEnd] === '>') return true;
  return false;
}

/**
 * Strips non-breaking space entities left by mail clients (e.g. QQ Mail's `text/plain` part) and
 * removes leading 4-space/tab indentation on ordinary prose lines so CommonMark renderers in QQ
 * and Telegram do not turn forwarded email paragraphs into accidental code blocks.
 */
function normalizeOriginalBody(body: string): string {
  const cleaned = body.replace(NBSP_ENTITY_RE, ' ');
  const lines = cleaned.replace(/\r\n?/g, '\n').split('\n');
  let activeFence: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const fenceMatch = FENCE_LINE_RE.exec(line);
    if (fenceMatch?.[1]) {
      const marker = fenceMatch[1];
      if (!activeFence) activeFence = marker[0] ?? '`';
      else if (marker[0] === activeFence) activeFence = null;
      continue;
    }
    if (activeFence) continue;
    if (INDENTED_CODE_LINE_RE.test(line) && !LIST_ITEM_RE.test(line)) {
      lines[i] = line.replace(/^[ \t]+/, '');
    }
  }
  return lines.join('\n');
}

/**
 * Normalizes mail-client indentation and `&nbsp;` entities, and collapses long bare URLs in
 * original message bodies into compact Markdown links so chat clients such as QQ render them
 * cleanly without accidental code blocks or raw URL walls.
 */
export function formatOriginalBody(body: string, locale: PushLocale | undefined): string {
  if (body.length === 0) return '';
  const normalized = normalizeOriginalBody(body);
  let output = '';
  let cursor = 0;
  for (const { url, start, end } of messageUrls(normalized)) {
    if (url.length <= ORIGINAL_LONG_URL_THRESHOLD) continue;
    if (isInsideExistingMarkdownLink(normalized, start, end)) continue;
    const lineContext = contextBeforeInlineUrl(normalized, start);
    output += normalized.slice(cursor, start) + formatMarkdownLink(url, locale, lineContext);
    cursor = end;
  }
  if (cursor === 0) return normalized;
  output += normalized.slice(cursor);
  return output;
}

/**
 * Escapes untrusted text like `escapeMarkdown`, except for exact source links verified in the
 * original event (excluding unrelated footer/unsubscribe links). Those are rendered as compact
 * Markdown links carrying the destination host while surrounding Markdown syntax remains escaped.
 */
function escapeMarkdownKeepingUrls(
  value: string,
  allowedUrls: ReadonlySet<string>,
  locale: PushLocale | undefined,
): string {
  if (allowedUrls.size === 0) return escapeMarkdown(value);
  let output = '';
  let cursor = 0;
  for (const { url, start, end } of messageUrls(value)) {
    if (!allowedUrls.has(url)) continue;
    const lineContext = contextBeforeInlineUrl(value, start);
    output +=
      escapeMarkdown(value.slice(cursor, start)) + formatMarkdownLink(url, locale, lineContext);
    cursor = end;
  }
  output += escapeMarkdown(value.slice(cursor));
  return output;
}

/** Single-line untrusted value (title, sender, key point, mailbox label). */
export function inlineText(
  value: string,
  allowedUrls?: ReadonlySet<string>,
  locale?: PushLocale,
): string {
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) return '';
  return allowedUrls
    ? escapeMarkdownKeepingUrls(collapsed, allowedUrls, locale)
    : escapeMarkdown(collapsed);
}

/** Multi-line untrusted value (AI summary, actions). */
export function blockText(
  value: string,
  allowedUrls?: ReadonlySet<string>,
  locale?: PushLocale,
): string {
  const normalized = value.replace(/\r\n?/g, '\n').trim();
  return allowedUrls
    ? escapeMarkdownKeepingUrls(normalized, allowedUrls, locale)
    : escapeMarkdown(normalized);
}

function readMetadataString(event: CanonicalEvent, key: string): string | undefined {
  const value = event.metadata[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * Push timestamp as `YYYY-MM-DD HH:mm` in the operator's timezone (the hub runs beside them), so a
 * 14:32 mail is never shown as 06:32. `timeZone` is only passed by tests to pin the conversion.
 */
export function formatPushTimestamp(iso: string, timeZone?: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(parsed);
  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('year')}-${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}`;
}

function formatParty(rawName: string | undefined, rawAddress: string | undefined): string {
  const nameTrimmed = rawName?.replace(/\s+/g, ' ').trim() ?? '';
  const addressTrimmed = rawAddress?.replace(/\s+/g, ' ').trim() ?? '';
  const name = inlineText(nameTrimmed);
  const address = inlineText(addressTrimmed);
  if (
    name.length > 0 &&
    address.length > 0 &&
    nameTrimmed.toLowerCase() !== addressTrimmed.toLowerCase()
  ) {
    return `${name} (${address})`;
  }
  return name || address;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readMetadataAttachments(event: CanonicalEvent): MailAttachmentSummary[] {
  const raw = event.metadata['attachments'];
  if (!Array.isArray(raw)) return [];
  const items: MailAttachmentSummary[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Partial<MailAttachmentSummary>;
    if (typeof record.filename !== 'string') continue;
    const filename = inlineText(record.filename);
    if (filename.length === 0) continue;
    const size =
      typeof record.size === 'number' && Number.isFinite(record.size) && record.size >= 0
        ? Math.floor(record.size)
        : null;
    items.push({
      filename,
      contentType:
        typeof record.contentType === 'string' ? record.contentType : 'application/octet-stream',
      size,
    });
  }
  return items;
}

function formatAttachmentLine(
  event: CanonicalEvent,
  locale: PushLocale | undefined,
): string | undefined {
  const strings = stringsFor(locale);
  const items = readMetadataAttachments(event);
  const rawCount = event.metadata['attachmentCount'];
  const count =
    typeof rawCount === 'number' && Number.isInteger(rawCount) && rawCount > 0
      ? Math.max(rawCount, items.length)
      : items.length;
  if (count === 0) return undefined;
  if (items.length === 0) {
    return locale === 'en-US'
      ? `📎 ${strings.attachments} · ${count}`
      : `📎 ${strings.attachments} · ${count} 个`;
  }
  const sep = locale === 'en-US' ? ', ' : '、';
  const shown = items.slice(0, DELIVERY_LIMITS.pushVisibleAttachmentsMax);
  const visible = shown
    .map((item) =>
      item.size !== null ? `${item.filename} (${formatByteSize(item.size)})` : item.filename,
    )
    .join(sep);
  const remaining = count - shown.length;
  const extra =
    remaining > 0 ? (locale === 'en-US' ? ` (+${remaining} more)` : ` 等 ${count} 个`) : '';
  return `📎 ${strings.attachments} (${count}) · ${visible}${extra}`;
}

export function sourceLines(
  event: CanonicalEvent,
  context: { locale?: PushLocale; sourceName?: string },
): string[] {
  const strings = stringsFor(context.locale);
  const sender = formatParty(event.sender.name, event.sender.address);
  const recipient = formatParty(
    readMetadataString(event, 'recipientName'),
    readMetadataString(event, 'recipientAddress'),
  );
  const accountAddress = inlineText(readMetadataString(event, 'accountAddress') ?? '');
  const mailbox =
    inlineText(readMetadataString(event, 'accountName') ?? '') ||
    inlineText(context.sourceName ?? '') ||
    inlineText(event.sourceKey);
  const timestamp = formatPushTimestamp(event.occurredAt);
  const attachmentLine = formatAttachmentLine(event, context.locale);

  const lines: string[] = [];
  if (attachmentLine) lines.push(attachmentLine);
  if (sender.length > 0) lines.push(`📧 ${strings.sender} · ${sender}`);
  if (recipient.length > 0) lines.push(`📥 ${strings.recipient} · ${recipient} · ${timestamp}`);
  else if (accountAddress.length > 0)
    lines.push(`📥 ${strings.recipient} · ${accountAddress} · ${timestamp}`);
  else if (mailbox.length > 0) lines.push(`📥 ${strings.mailbox} · ${mailbox} · ${timestamp}`);
  else lines.push(`📥 ${timestamp}`);
  return lines;
}
