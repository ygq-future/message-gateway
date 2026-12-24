import { DEFAULT_PUSH, renderTemplate, type CanonicalEvent } from '@mg/shared';
import {
  aiCategoryZh,
  DELIVERY_LIMITS,
  DEFAULT_PUSH_LOCALE,
  knownAiCategory,
  PUSH_LOCALES,
  type PushLocale,
} from '@mg/shared/contracts';
import { allowedSourceUrlsInText, sourceLinkLabelsInText } from '../ai/restore';
import type { AiPatch, AiUrgency } from '../ai/types';
import { detectTrustedOtpCode } from './otp-detection';
import {
  blockText,
  escapeMarkdown,
  formatOriginalBody,
  formatPushTimestamp,
  inlineText,
  sourceLines,
  stringsFor,
  type PushStrings,
} from './render-markdown';
import type { RoutingRule } from './types';

export const MESSAGE_CONTENT_MAX_CHARS = DELIVERY_LIMITS.messageContentMaxChars;

/** Language of the locally rendered push body (AI text keeps its own configured language). */
export { escapeMarkdown, formatPushTimestamp, PUSH_LOCALES, type PushLocale, type PushStrings };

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
  const sourceLabels = new Map([
    ...sourceLinkLabelsInText(event.title),
    ...sourceLinkLabelsInText(event.content),
  ]);
  const rawSummary = blockText(patch.summary, allowedUrls, context.locale, sourceLabels);
  const keyPoints = patch.keyPoints
    .map((entry) => inlineText(entry, allowedUrls, context.locale, sourceLabels))
    .filter((entry) => entry.length > 0);
  const actions = patch.actions
    .map((entry) => inlineText(entry, allowedUrls, context.locale, sourceLabels))
    .filter((entry) => entry.length > 0);
  const rawTitle =
    inlineText(patch.title ?? '', allowedUrls, context.locale, sourceLabels) ||
    inlineText(event.title, allowedUrls, context.locale, sourceLabels);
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
