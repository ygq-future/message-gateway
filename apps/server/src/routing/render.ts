import { DEFAULT_PUSH, renderTemplate, type CanonicalEvent } from '@mg/shared';
import {
  aiCategoryZh,
  DELIVERY_LIMITS,
  DEFAULT_PUSH_LOCALE,
  knownAiCategory,
  PUSH_LOCALES,
  type PushLocale,
} from '@mg/shared/contracts';
import { allowedSourceUrlsInText, isUnrelatedLink, messageUrls } from '../ai/restore';
import type { AiPatch, AiUrgency } from '../ai/types';
import { detectTrustedOtpCode } from './otp-detection';
import type { RoutingRule } from './types';

export const MESSAGE_CONTENT_MAX_CHARS = DELIVERY_LIMITS.messageContentMaxChars;

/** Language of the locally rendered push body (AI text keeps its own configured language). */
export { PUSH_LOCALES, type PushLocale };

export interface PushStrings {
  urgency: Record<AiUrgency, string>;
  actions: string;
  original: string;
  noSubject: string;
  sender: string;
  recipient: string;
  mailbox: string;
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

const URGENCY_ICONS: Record<AiUrgency, string> = {
  critical: '🔴',
  high: '🟠',
  normal: '🔵',
  low: '⚪',
};

/**
 * Separates the message body from its source footer. A literal `---` is a MarkdownV2 escape target
 * in Telegram and a discarded horizontal rule in QQ's Markdown, so an em-dash rule is used instead.
 */
const SOURCE_DIVIDER = '————————';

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

const NBSP_ENTITY_RE = /&(?:nbsp|#160|#x0*a0);|\u00a0/gi;
const FENCE_LINE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const LIST_ITEM_RE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
const INDENTED_CODE_LINE_RE = /^(?:[ \t]*\t|[ ]{4,})/;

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
function formatOriginalBody(body: string, locale: PushLocale | undefined): string {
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
function inlineText(value: string, allowedUrls?: ReadonlySet<string>, locale?: PushLocale): string {
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) return '';
  return allowedUrls
    ? escapeMarkdownKeepingUrls(collapsed, allowedUrls, locale)
    : escapeMarkdown(collapsed);
}

/** Multi-line untrusted value (AI summary, actions). */
function blockText(value: string, allowedUrls?: ReadonlySet<string>, locale?: PushLocale): string {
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

export interface PushRenderContext {
  /** Global push-body language used when a rule inherits it; omitted means simplified Chinese. */
  locale?: PushLocale;
  /** Source/mailbox display name resolved by the caller (`sources.name`). */
  sourceName?: string;
  /** AI failure fallback: always render the original message, ignoring smart/custom presets. */
  forceOriginal?: boolean;
}

/** An explicit per-rule language wins; `inherit` (or a missing legacy value) follows the global one. */
export function resolveRulePushLocale(
  rule: Pick<RoutingRule, 'pushLocale'>,
  fallbackLocale: PushLocale | undefined,
): PushLocale {
  if (rule.pushLocale === 'zh-CN' || rule.pushLocale === 'en-US') return rule.pushLocale;
  return fallbackLocale ?? DEFAULT_PUSH_LOCALE;
}

function stringsFor(locale: PushLocale | undefined): PushStrings {
  return (locale ? PUSH_STRINGS[locale] : undefined) ?? PUSH_STRINGS['zh-CN'];
}

function urgencyBadge(
  urgency: AiUrgency,
  locale: PushLocale | undefined,
  category: string,
): string {
  const strings = stringsFor(locale);
  const icon = URGENCY_ICONS[urgency] ?? URGENCY_ICONS.normal;
  const label = strings.urgency[urgency] ?? strings.urgency.normal;
  const collapsedCategory = category.replace(/\s+/g, ' ').trim();
  const heading = collapsedCategory.length > 0 ? `${label} · ${collapsedCategory}` : label;
  return `${icon} **${escapeMarkdown(heading)}**`;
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

function sourceLines(event: CanonicalEvent, context: PushRenderContext): string[] {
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

  const lines: string[] = [];
  if (sender.length > 0) lines.push(`📧 ${strings.sender} · ${sender}`);
  if (recipient.length > 0) lines.push(`📥 ${strings.recipient} · ${recipient} · ${timestamp}`);
  else if (accountAddress.length > 0)
    lines.push(`📥 ${strings.recipient} · ${accountAddress} · ${timestamp}`);
  else if (mailbox.length > 0) lines.push(`📥 ${strings.mailbox} · ${mailbox} · ${timestamp}`);
  else lines.push(`📥 ${timestamp}`);
  return lines;
}

/**
 * Wraps exact standalone occurrences of a verified numeric OTP code in canonical Markdown inline
 * code (`code`) while leaving Markdown link destinations and existing inline code untouched.
 */
function highlightOtpInline(text: string, code: string): { text: string; highlighted: boolean } {
  const pattern = new RegExp(`(?<![A-Za-z0-9\`])${code}(?![A-Za-z0-9\`])`, 'g');
  let highlighted = false;
  let output = '';
  let cursor = 0;

  while (cursor < text.length) {
    const linkStart = text.indexOf('](', cursor);
    const segmentEnd = linkStart === -1 ? text.length : linkStart + 2;
    const segment = text.slice(cursor, segmentEnd);
    output += segment.replace(pattern, () => {
      highlighted = true;
      return `\`${code}\``;
    });
    if (linkStart === -1) break;

    let urlEnd = segmentEnd;
    let depth = 1;
    while (urlEnd < text.length && depth > 0) {
      if (text[urlEnd] === '(') depth += 1;
      else if (text[urlEnd] === ')') depth -= 1;
      urlEnd += 1;
    }
    output += text.slice(segmentEnd, urlEnd);
    cursor = urlEnd;
  }

  return { text: output, highlighted };
}

function originalMessage(
  event: CanonicalEvent,
  context: PushRenderContext,
  otpCode: string | undefined,
): string {
  const strings = stringsFor(context.locale);
  const subject = inlineText(event.title) || strings.noSubject;
  const body = formatOriginalBody(event.content.trim(), context.locale);
  const parts = [`### ${subject}`];
  // Place verified OTP codes on a dedicated canonical inline-code line for fast copy/highlighting.
  if (otpCode) parts.push(`\`${otpCode}\``);
  if (body.length > 0) parts.push(body);
  parts.push(SOURCE_DIVIDER, sourceLines(event, context).join('\n'));
  return parts.join('\n\n');
}

function smartBlock(
  event: CanonicalEvent,
  patch: AiPatch,
  context: PushRenderContext,
  otpCode: string | undefined,
): string | undefined {
  const strings = stringsFor(context.locale);
  const allowedUrls = new Set([
    ...allowedSourceUrlsInText(event.content),
    ...allowedSourceUrlsInText(event.title),
  ]);
  const rawSummary = blockText(patch.summary, allowedUrls, context.locale);
  const keyPoints = patch.keyPoints
    .map((entry) => inlineText(entry, allowedUrls, context.locale))
    .filter((entry) => entry.length > 0);
  const actions = patch.actions
    .map((entry) => inlineText(entry, allowedUrls, context.locale))
    .filter((entry) => entry.length > 0);
  const rawTitle =
    inlineText(patch.title ?? '', allowedUrls, context.locale) ||
    inlineText(event.title, allowedUrls, context.locale);
  const identifier = knownAiCategory(patch.category);
  const category =
    identifier === 'other'
      ? ''
      : identifier && context.locale !== 'en-US'
        ? aiCategoryZh(identifier)
        : patch.category;

  if (rawSummary.length === 0 && keyPoints.length === 0 && rawTitle.length === 0) return undefined;

  const summaryHighlighted =
    otpCode !== undefined ? highlightOtpInline(rawSummary, otpCode) : undefined;
  const titleHighlighted =
    otpCode !== undefined ? highlightOtpInline(rawTitle, otpCode) : undefined;
  const summary = summaryHighlighted ? summaryHighlighted.text : rawSummary;
  const title = titleHighlighted ? titleHighlighted.text : rawTitle;
  const needsStandaloneOtp =
    otpCode !== undefined && !summaryHighlighted?.highlighted && !titleHighlighted?.highlighted;

  const sections: string[] = [urgencyBadge(patch.urgency, context.locale, category)];
  const heading = needsStandaloneOtp
    ? title || escapeMarkdown(strings.urgency[patch.urgency])
    : title;
  if (heading.length > 0) sections.push(`### ${heading}`);
  if (needsStandaloneOtp) sections.push(`\`${otpCode}\``);
  if (summary.length > 0) sections.push(summary);
  if (keyPoints.length > 0) sections.push(keyPoints.map((point) => `- ${point}`).join('\n'));
  if (actions.length > 0) {
    sections.push(`**${strings.actions}**`, ...actions.map((action) => `- ${action}`));
  }
  return sections.join('\n\n');
}

export interface PresetRenderResult {
  content: string;
  /** True when a smart preset had to fall back to the original message because AI output is unusable. */
  fallbackApplied: boolean;
  /** Verified numeric OTP code emitted in canonical inline-code syntax, if present. */
  otpCode?: string;
}

/**
 * Preset renderer. `smart`/`summary_original` need a usable AI patch and degrade to the original
 * message (still with its source footer) when AI is unavailable, so a rule never silently sends an
 * empty notification.
 */
export function renderPresetContent(
  rule: RoutingRule,
  event: CanonicalEvent,
  patch: AiPatch | undefined,
  context: PushRenderContext,
): PresetRenderResult {
  const locale = resolveRulePushLocale(rule, context.locale);
  const renderContext = locale === context.locale ? context : { ...context, locale };
  const otpCode = detectTrustedOtpCode(event);
  if (context.forceOriginal) {
    return {
      content: originalMessage(event, renderContext, otpCode),
      fallbackApplied: true,
      ...(otpCode ? { otpCode } : {}),
    };
  }
  if (rule.contentPreset === 'custom') {
    const rendered = renderTemplate(rule.messageTemplate, {
      event: {
        eventId: event.eventId,
        sourceType: event.sourceType,
        sourceKey: event.sourceKey,
        occurredAt: event.occurredAt,
        receivedAt: event.receivedAt,
        sender: event.sender,
        title: event.title,
        content: event.content,
        tags: event.tags,
        metadata: event.metadata,
      },
      ai: patch ?? {},
    });
    const content = rendered.trim();
    return {
      content: content.length > 0 ? content : event.content || event.title || '(empty event)',
      fallbackApplied: false,
    };
  }

  if (rule.contentPreset === 'original') {
    return {
      content: originalMessage(event, renderContext, otpCode),
      fallbackApplied: false,
      ...(otpCode ? { otpCode } : {}),
    };
  }

  const smart = patch ? smartBlock(event, patch, renderContext, otpCode) : undefined;
  if (!smart) {
    return {
      content: originalMessage(event, renderContext, otpCode),
      fallbackApplied: true,
      ...(otpCode ? { otpCode } : {}),
    };
  }

  if (rule.contentPreset === 'smart') {
    return {
      content: [smart, SOURCE_DIVIDER, sourceLines(event, renderContext).join('\n')].join('\n\n'),
      fallbackApplied: false,
      ...(otpCode ? { otpCode } : {}),
    };
  }

  const strings = stringsFor(renderContext.locale);
  const subject = inlineText(event.title) || strings.noSubject;
  const body = formatOriginalBody(event.content.trim(), renderContext.locale);
  const original = [`**${strings.original}**`, `### ${subject}`];
  if (body.length > 0) original.push(body);
  return {
    content: [
      smart,
      SOURCE_DIVIDER,
      original.join('\n\n'),
      sourceLines(event, renderContext).join('\n'),
    ].join('\n\n'),
    fallbackApplied: false,
    ...(otpCode ? { otpCode } : {}),
  };
}

export interface RenderedRulePush {
  content: string;
  urgency: AiUrgency;
  fallbackApplied: boolean;
  otpCode?: string;
}

function clipContent(content: string): string {
  if (content.length <= MESSAGE_CONTENT_MAX_CHARS) return content;
  return content.slice(0, MESSAGE_CONTENT_MAX_CHARS);
}

/**
 * Renders the rule's configured preset with locally restored AI values. The outbound push is the
 * user's own copy, so it is never masked again: only text leaving for an external AI provider is
 * redacted upstream.
 */
export function renderRulePush(
  rule: RoutingRule,
  event: CanonicalEvent,
  patch: AiPatch | undefined,
  options: PushRenderContext,
): RenderedRulePush {
  const rendered = renderPresetContent(rule, event, patch, options);
  return {
    content: clipContent(rendered.content),
    urgency: patch?.urgency ?? DEFAULT_PUSH.urgency,
    fallbackApplied: rendered.fallbackApplied,
    ...(rendered.otpCode ? { otpCode: rendered.otpCode } : {}),
  };
}
