import { DEFAULT_PUSH, renderTemplate, type CanonicalEvent } from '@mg/shared';
import { aiCategoryZh, knownAiCategory } from '@mg/shared/contracts';
import { DEFAULT_PUSH_LOCALE, PUSH_LOCALES, type PushLocale } from '@mg/shared/contracts';
import { confirmationUrlsInText, messageUrls } from '../ai/restore';
import type { AiPatch, AiUrgency } from '../ai/types';
import type { RoutingRule } from './types';

export const MESSAGE_CONTENT_MAX_CHARS = 64 * 1024;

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
  },
  'en-US': {
    urgency: { critical: 'Critical', high: 'Important', normal: 'Normal', low: 'Low priority' },
    actions: 'Suggested actions',
    original: 'Original',
    noSubject: '(no subject)',
    sender: 'From',
    recipient: 'To',
    mailbox: 'Source',
  },
};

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

/**
 * Escapes untrusted text like `escapeMarkdown`, except for exact confirmation links that were
 * verified in the original event. Those keep their literal URL (still safe as plain text because
 * surrounding Markdown syntax is escaped) so recipients can actually open the confirmation link.
 */
function escapeMarkdownKeepingUrls(value: string, allowedUrls: ReadonlySet<string>): string {
  if (allowedUrls.size === 0) return escapeMarkdown(value);
  let output = '';
  let cursor = 0;
  for (const { url, start, end } of messageUrls(value)) {
    if (!allowedUrls.has(url)) continue;
    output += escapeMarkdown(value.slice(cursor, start)) + url;
    cursor = end;
  }
  output += escapeMarkdown(value.slice(cursor));
  return output;
}

/** Single-line untrusted value (title, sender, key point, mailbox label). */
function inlineText(value: string, allowedUrls?: ReadonlySet<string>): string {
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) return '';
  return allowedUrls
    ? escapeMarkdownKeepingUrls(collapsed, allowedUrls)
    : escapeMarkdown(collapsed);
}

/** Multi-line untrusted value (AI summary, actions). */
function blockText(value: string, allowedUrls?: ReadonlySet<string>): string {
  const normalized = value.replace(/\r\n?/g, '\n').trim();
  return allowedUrls
    ? escapeMarkdownKeepingUrls(normalized, allowedUrls)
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

function originalMessage(event: CanonicalEvent, context: PushRenderContext): string {
  const strings = stringsFor(context.locale);
  const subject = inlineText(event.title) || strings.noSubject;
  const body = event.content.trim();
  const parts = [`### ${subject}`];
  if (body.length > 0) parts.push(body);
  parts.push(SOURCE_DIVIDER, sourceLines(event, context).join('\n'));
  return parts.join('\n\n');
}

const OTP_CONTEXT_RE =
  /(?:验证码|校验码|动态码|确认码|一次性密码|verification\s+code|one[-\s]?time\s+(?:code|passcode)|\botp\b|\bpasscode\b|\bcode\b)[^0-9\n]{0,16}(?<!\d)(\d{4,8})(?!\d)/i;

/**
 * Compact OTP layout only for short messages whose code sits next to an explicit code keyword, so
 * an ordinary short mail that happens to contain digits keeps the full structured layout.
 */
function detectOtpCode(event: CanonicalEvent, patch: AiPatch | undefined): string | undefined {
  if (event.content.length > 600) return undefined;
  const code = OTP_CONTEXT_RE.exec(event.title)?.[1] ?? OTP_CONTEXT_RE.exec(event.content)?.[1];
  if (!code || patch?.summary.includes(code) || patch?.title.includes(code)) return undefined;
  return code;
}

function smartBlock(
  event: CanonicalEvent,
  patch: AiPatch,
  context: PushRenderContext,
): string | undefined {
  const strings = stringsFor(context.locale);
  const allowedUrls = new Set([
    ...confirmationUrlsInText(event.content),
    ...confirmationUrlsInText(event.title),
  ]);
  const summary = blockText(patch.summary, allowedUrls);
  const keyPoints = patch.keyPoints
    .map((entry) => inlineText(entry, allowedUrls))
    .filter((entry) => entry.length > 0);
  const actions = patch.actions
    .map((entry) => inlineText(entry, allowedUrls))
    .filter((entry) => entry.length > 0);
  const title = inlineText(patch.title ?? '', allowedUrls) || inlineText(event.title, allowedUrls);
  const identifier = knownAiCategory(patch.category);
  const category =
    identifier === 'other'
      ? ''
      : identifier && context.locale !== 'en-US'
        ? aiCategoryZh(identifier)
        : patch.category;

  if (summary.length === 0 && keyPoints.length === 0 && title.length === 0) return undefined;

  const otpCode = detectOtpCode(event, patch);
  const sections: string[] = [urgencyBadge(patch.urgency, context.locale, category)];
  const heading = otpCode ? title || escapeMarkdown(strings.urgency[patch.urgency]) : title;
  if (heading.length > 0) sections.push(`### ${heading}`);
  if (otpCode) sections.push(`**\`${otpCode}\`**`);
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
  if (context.forceOriginal) {
    return { content: originalMessage(event, renderContext), fallbackApplied: true };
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
    return { content: originalMessage(event, renderContext), fallbackApplied: false };
  }

  const smart = patch ? smartBlock(event, patch, renderContext) : undefined;
  if (!smart) {
    return { content: originalMessage(event, renderContext), fallbackApplied: true };
  }

  if (rule.contentPreset === 'smart') {
    return {
      content: [smart, SOURCE_DIVIDER, sourceLines(event, renderContext).join('\n')].join('\n\n'),
      fallbackApplied: false,
    };
  }

  const strings = stringsFor(renderContext.locale);
  const subject = inlineText(event.title) || strings.noSubject;
  const body = event.content.trim();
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
  };
}

export interface RenderedRulePush {
  content: string;
  urgency: AiUrgency;
  fallbackApplied: boolean;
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
  };
}
