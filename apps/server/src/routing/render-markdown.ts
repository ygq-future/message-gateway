import type { CanonicalEvent } from '@mg/shared';
import { DELIVERY_LIMITS, type MailAttachmentSummary, type PushLocale } from '@mg/shared/contracts';
import {
  isDecorativeImageUrl,
  isUnrelatedLink,
  messageUrls,
  scanMarkdownLinks,
} from '../ai/restore';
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
const INLINE_LABEL_CONTEXT_MAX_CHARS = 40;
const RESET_PASSWORD_URL_RE =
  /reset[-_]?password|set[-_]?password|forgot[-_]?password|重置密码|重设密码|忘记密码/i;
const ACCEPT_INVITE_URL_RE = /accept[-_]?invit|邀请/i;
const SIGN_IN_URL_RE = /sign[-_\s]?in|log[-_\s]?in|magic[-_]?link|登录/i;
const CONFIRM_URL_RE = /confirm|verif|activat|validat|确认|验证|激活|绑定/i;
const PR_PATH_RE = /\/pulls?\/(\d+)(?:\/|$|\?|#)/i;
const MR_PATH_RE = /\/merge_requests\/(\d+)(?:\/|$|\?|#)/i;
const ISSUE_PATH_RE = /\/issues\/(\d+)(?:\/|$|\?|#)/i;
const DISCUSSION_PATH_RE = /\/discussions\/(\d+)(?:\/|$|\?|#)/i;
const COMMIT_PATH_RE = /\/commits?\/([0-9a-f]{7,40})(?:\/|$|\?|#)/i;
const RELEASE_TAG_PATH_RE = /\/releases\/tag\/([^/?#]+)/i;
const USER_ATTACHMENT_IMAGE_RE = /\/user-attachments\/assets\/[^/?#]+/i;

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
const ZERO_WIDTH_NOISE_RE = /(?:\u034f|\u200c|\u200d|\ufeff|\u00ad)/g;
const DUPLICATE_BRACKETED_EMAIL_RE =
  /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})[ \t]*\[[ \t]*(?:mailto:)?\1[ \t]*\]/gi;
const BRACKETED_URL_RE = /\[(https?:\/\/[^\s\]]+)\](?!\()/gi;
const LABELED_BRACKETED_URL_LINE_RE = /^([^\n[\]<>]{1,60}?)[ \t]+\[(https?:\/\/[^\s\]]+)\][ \t]*$/i;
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

function structuredResourceLabel(
  pathAndQuery: string,
  locale: PushLocale | undefined,
): string | undefined {
  const pr = PR_PATH_RE.exec(pathAndQuery);
  if (pr?.[1]) return `PR #${pr[1]}`;
  const mr = MR_PATH_RE.exec(pathAndQuery);
  if (mr?.[1]) return `MR #${mr[1]}`;
  const issue = ISSUE_PATH_RE.exec(pathAndQuery);
  if (issue?.[1]) return `Issue #${issue[1]}`;
  const discussion = DISCUSSION_PATH_RE.exec(pathAndQuery);
  if (discussion?.[1]) return `Discussion #${discussion[1]}`;
  const commit = COMMIT_PATH_RE.exec(pathAndQuery);
  if (commit?.[1]) return `Commit ${commit[1].slice(0, 7)}`;
  const release = RELEASE_TAG_PATH_RE.exec(pathAndQuery);
  if (release?.[1]) {
    try {
      return `Release ${decodeURIComponent(release[1]).slice(0, 24)}`;
    } catch {
      return `Release ${release[1].slice(0, 24)}`;
    }
  }
  if (USER_ATTACHMENT_IMAGE_RE.test(pathAndQuery)) {
    return locale === 'en-US' ? 'View image' : '查看图片';
  }
  return undefined;
}

function linkLabelForUrl(url: string, locale: PushLocale | undefined, contextText = ''): string {
  const strings = stringsFor(locale);
  const pathAndQuery = url.replace(/^https?:\/\/[^/?#]+/i, '');
  const host = linkHost(url);
  const resourceLabel = structuredResourceLabel(pathAndQuery, locale);
  if (resourceLabel) {
    return host.length > 0 ? `${resourceLabel} · ${host}` : resourceLabel;
  }
  const isGeneric = isUnrelatedLink(pathAndQuery, contextText);
  const labelContext = contextText.length <= INLINE_LABEL_CONTEXT_MAX_CHARS ? contextText : '';
  const probe = labelContext.length > 0 ? `${pathAndQuery}\n${labelContext}` : pathAndQuery;
  let action = strings.openLink;
  if (!isGeneric) {
    if (RESET_PASSWORD_URL_RE.test(probe)) action = strings.resetPasswordLink;
    else if (ACCEPT_INVITE_URL_RE.test(probe)) action = strings.acceptInviteLink;
    else if (SIGN_IN_URL_RE.test(probe)) action = strings.signInLink;
    else if (CONFIRM_URL_RE.test(probe)) action = strings.confirmLink;
  }
  return host.length > 0 ? `${action} · ${host}` : action;
}

function contextBeforeInlineUrl(text: string, urlStart: number): string {
  const lineStart = text.lastIndexOf('\n', urlStart - 1) + 1;
  const sameLine = text
    .slice(lineStart, urlStart)
    .replace(/^.*https?:\/\/\S*/i, '')
    .trim();
  // Stop at the last sentence boundary so summary prose ("保存的登录信息……。") never leaks into
  // the action label of a trailing URL.
  const afterSentence = sameLine.replace(/^.*(?:[。！？]|[.!?](?=\s|$))\s*/, '').trim();
  return afterSentence.slice(-120);
}

function formatMarkdownLink(
  url: string,
  locale: PushLocale | undefined,
  contextText = '',
  explicitLabel?: string,
): string {
  const rawLabel = explicitLabel?.trim() || linkLabelForUrl(url, locale, contextText);
  const label = escapeMarkdown(rawLabel);
  return `[${label}](${escapeMarkdownLinkUrl(url)})`;
}

function isInsideExistingMarkdownLink(text: string, urlStart: number): boolean {
  return urlStart >= 2 && text.slice(urlStart - 2, urlStart) === '](';
}

/**
 * Strips non-breaking space entities left by mail clients (e.g. QQ Mail's `text/plain` part),
 * cleans legacy `html-to-text` artifacts (bracketed logo/icon `.png` URLs, duplicated `email
 * [email]` tokens, and `label [url]` pairs), and removes accidental 4-space/tab indentation on
 * ordinary prose lines so CommonMark renderers do not turn paragraphs into code blocks.
 */
function normalizeOriginalBody(body: string, locale: PushLocale | undefined): string {
  const cleaned = body.replace(NBSP_ENTITY_RE, ' ').replace(ZERO_WIDTH_NOISE_RE, '');
  const lines = cleaned.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let activeFence: string | null = null;
  let prevUrl: string | null = null;
  let prevNonEmptyLine = '';

  for (const rawLine of lines) {
    let line = rawLine;
    const fenceMatch = FENCE_LINE_RE.exec(line);
    if (fenceMatch?.[1]) {
      const marker = fenceMatch[1];
      if (!activeFence) activeFence = marker[0] ?? '`';
      else if (marker[0] === activeFence) activeFence = null;
      out.push(line);
      prevUrl = null;
      prevNonEmptyLine = line;
      continue;
    }
    if (activeFence) {
      out.push(line);
      continue;
    }
    if (INDENTED_CODE_LINE_RE.test(line) && !LIST_ITEM_RE.test(line)) {
      line = line.replace(/^[ \t]+/, '');
    }

    line = line.replace(DUPLICATE_BRACKETED_EMAIL_RE, '$1');

    // Strip bracketed decorative image URLs (`[https://.../logo.png]`). When one sits between
    // two text segments on the same line (e.g. icon + text table rows), split them onto new lines.
    const expanded = line
      .replace(BRACKETED_URL_RE, (full, url: string, offset: number, source: string) => {
        if (!isDecorativeImageUrl(url)) return full;
        const before = source.slice(0, offset).trim();
        const after = source.slice(offset + full.length).trim();
        return before.length > 0 && after.length > 0 ? '\n' : ' ';
      })
      .split('\n');

    for (const part of expanded) {
      const isNestedList = LIST_ITEM_RE.test(part);
      let current = isNestedList
        ? part.replace(
            /^([ \t]*)(.*)$/,
            (_m, indent: string, rest: string) => indent + rest.replace(/[ \t]+/g, ' ').trimEnd(),
          )
        : part.replace(/[ \t]+/g, ' ').trim();
      if (current.trim().length === 0) {
        if (part.trim().length === 0 && rawLine.trim().length === 0) out.push('');
        continue;
      }

      const labeledBracketed = LABELED_BRACKETED_URL_LINE_RE.exec(current);
      if (
        labeledBracketed?.[1] &&
        labeledBracketed[2] &&
        !/https?:\/\//i.test(labeledBracketed[1])
      ) {
        current = formatMarkdownLink(labeledBracketed[2], locale, '', labeledBracketed[1]);
      } else {
        const standaloneBracketed = /^\[(https?:\/\/[^\s\]]+)\]$/i.exec(current);
        if (standaloneBracketed?.[1]) {
          const url = standaloneBracketed[1];
          if (prevUrl && url === prevUrl) continue;
          current = formatMarkdownLink(url, locale);
        } else {
          current = current.replace(
            BRACKETED_URL_RE,
            (_m, url: string, offset: number, src: string) =>
              formatMarkdownLink(url, locale, contextBeforeInlineUrl(src, offset)),
          );
        }
      }

      const singleMdLink = /^\[[^\]]+\]\((https?:\/\/[^\s)]+)\)$/i.exec(current);
      const bareUrl = /^(https?:\/\/\S+)$/i.exec(current);
      const lineUrl = singleMdLink?.[1] ?? bareUrl?.[1] ?? null;
      if (bareUrl && prevUrl && bareUrl[1] === prevUrl) continue;
      if (singleMdLink && prevUrl && singleMdLink[1] === prevUrl && prevNonEmptyLine === current) {
        continue;
      }

      out.push(current);
      prevNonEmptyLine = current;
      if (lineUrl) {
        prevUrl = lineUrl;
      } else {
        const embedded =
          /\((https?:\/\/[^\s)]+)\)/i.exec(current) ?? /(https?:\/\/\S+)/i.exec(current);
        prevUrl = embedded?.[1] ?? null;
      }
    }
  }

  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Normalizes mail-client indentation, entities, and legacy `html-to-text` artifacts, and folds
 * long bare or angle-bracketed URLs in original message bodies into compact Markdown links so
 * chat clients such as QQ and Telegram render them cleanly without raw URL walls.
 */
export function formatOriginalBody(body: string, locale: PushLocale | undefined): string {
  if (body.length === 0) return '';
  const normalized = normalizeOriginalBody(body, locale);
  let output = '';
  let cursor = 0;
  for (const { url, start, end } of messageUrls(normalized)) {
    if (url.length <= ORIGINAL_LONG_URL_THRESHOLD) continue;
    if (isInsideExistingMarkdownLink(normalized, start)) continue;
    const isAngleBracketed = start >= 1 && normalized[start - 1] === '<' && normalized[end] === '>';
    const replaceStart = isAngleBracketed ? start - 1 : start;
    const replaceEnd = isAngleBracketed ? end + 1 : end;
    const lineContext = contextBeforeInlineUrl(normalized, replaceStart);
    output += normalized.slice(cursor, replaceStart) + formatMarkdownLink(url, locale, lineContext);
    cursor = replaceEnd;
  }
  if (cursor === 0) return normalized;
  output += normalized.slice(cursor);
  return output;
}

function resolveAllowedUrl(url: string, allowedUrls: ReadonlySet<string>): string | undefined {
  if (allowedUrls.has(url)) return url;
  const encoded = escapeMarkdownLinkUrl(url);
  if (allowedUrls.has(encoded)) return encoded;
  const decoded = url.replace(/%28/gi, '(').replace(/%29/gi, ')');
  if (allowedUrls.has(decoded)) return decoded;
  return undefined;
}

/**
 * Escapes untrusted text like `escapeMarkdown`, except for exact source links verified in the
 * original event (excluding unrelated footer/unsubscribe links and decorative logos). Verified
 * Markdown `[label](url)` links preserve their readable label while verified bare URLs reuse the
 * source anchor label when available or fall back to a compact host-qualified label.
 */
function escapeMarkdownKeepingUrls(
  value: string,
  allowedUrls: ReadonlySet<string>,
  locale: PushLocale | undefined,
  sourceLabels?: ReadonlyMap<string, string>,
): string {
  if (allowedUrls.size === 0) return escapeMarkdown(value);

  interface VerifiedLinkSpan {
    readonly start: number;
    readonly end: number;
    readonly url: string;
    readonly explicitLabel?: string;
  }

  const spans: VerifiedLinkSpan[] = [];
  for (const link of scanMarkdownLinks(value)) {
    const matchedUrl = resolveAllowedUrl(link.url, allowedUrls);
    if (!matchedUrl) continue;
    const safeExplicit =
      link.label.length > 0 && link.label !== link.url && !/^https?:\/\//i.test(link.label)
        ? link.label
        : undefined;
    spans.push({
      start: link.start,
      end: link.end,
      url: matchedUrl,
      ...(safeExplicit ? { explicitLabel: safeExplicit } : {}),
    });
  }

  for (const { url, start, end } of messageUrls(value)) {
    if (spans.some((span) => start < span.end && end > span.start)) continue;
    const matchedUrl = resolveAllowedUrl(url, allowedUrls);
    if (!matchedUrl) continue;
    spans.push({ start, end, url: matchedUrl });
  }

  if (spans.length === 0) return escapeMarkdown(value);
  spans.sort((a, b) => a.start - b.start);

  let output = '';
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    const lineContext = contextBeforeInlineUrl(value, span.start);
    const label =
      span.explicitLabel ??
      sourceLabels?.get(span.url) ??
      sourceLabels?.get(escapeMarkdownLinkUrl(span.url));
    output +=
      escapeMarkdown(value.slice(cursor, span.start)) +
      formatMarkdownLink(span.url, locale, lineContext, label);
    cursor = span.end;
  }
  output += escapeMarkdown(value.slice(cursor));
  return output;
}

/** Single-line untrusted value (title, sender, key point, mailbox label). */
export function inlineText(
  value: string,
  allowedUrls?: ReadonlySet<string>,
  locale?: PushLocale,
  sourceLabels?: ReadonlyMap<string, string>,
): string {
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) return '';
  return allowedUrls
    ? escapeMarkdownKeepingUrls(collapsed, allowedUrls, locale, sourceLabels)
    : escapeMarkdown(collapsed);
}

/** Multi-line untrusted value (AI summary, actions). */
export function blockText(
  value: string,
  allowedUrls?: ReadonlySet<string>,
  locale?: PushLocale,
  sourceLabels?: ReadonlyMap<string, string>,
): string {
  const normalized = value.replace(/\r\n?/g, '\n').trim();
  return allowedUrls
    ? escapeMarkdownKeepingUrls(normalized, allowedUrls, locale, sourceLabels)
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
