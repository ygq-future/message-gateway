import type { PlaceholderVault, RestoreDetailedResult } from '../redaction/placeholder-vault';
import type { FieldRedactionReport } from '../redaction/types';
import { scanUrls, type UrlMatch } from '../redaction/url-compaction';
import type { AiPatch } from './types';

export interface RestoredAiPatch {
  patch: AiPatch;
  /** Placeholder-like tokens the model corrupted or invented; the caller must degrade. */
  corrupted: string[];
}

export interface RestoredAiPatchDetailed {
  title: RestoreDetailedResult;
  summary: RestoreDetailedResult;
  reason: RestoreDetailedResult;
  keyPoints: RestoreDetailedResult[];
  actions: RestoreDetailedResult[];
  tags: RestoreDetailedResult[];
  corrupted: string[];
}

export type ConfirmationLinkMatch = UrlMatch;

const CONFIRMATION_CONTEXT_RE =
  /\b(?:confirm\w*|verif\w*|activat\w*|validat\w*|reset\s+password|set\s+password|sign[-\s]?in|log[-\s]?in|magic\s+link|accept\s+invitation|email\s+address)\b|确认|验证|激活|绑定|重置密码|登录链接|确认邮箱|验证邮箱/i;
const UNRELATED_CONTEXT_RE =
  /\b(?:support|help|unsubscribe|privacy|terms|contact|preferences|footer)\b|客服|帮助|退订|隐私|条款|支持/i;
const CONFIRMATION_PATH_RE =
  /\/(?:confirm[a-z-]*|verif[a-z-]*|activat[a-z-]*|validat[a-z-]*|email-confirm[a-z-]*|reset-password|set-password|magic-link)(?:\/|$|\?)/i;
const UNRELATED_PATH_RE =
  /\/(?:support|help|unsubscribe(?:[-_][a-z]+)*|privacy|terms|contact|preferences)(?:\/|$|\?)/i;

export function isUnrelatedLink(pathAndQuery: string, contextText: string): boolean {
  return UNRELATED_CONTEXT_RE.test(contextText) || UNRELATED_PATH_RE.test(pathAndQuery);
}

function contextBeforeUrl(text: string, urlStart: number): string {
  const lineStart = text.lastIndexOf('\n', urlStart - 1) + 1;
  const sameLine = text
    .slice(lineStart, urlStart)
    .replace(/^.*https?:\/\/\S*/i, '')
    .replace(/^[\s>*\-•·]+/, '')
    .trim();
  if (sameLine.length >= 2 && !/^(?:url|link|链接|\d+[.)、])\s*[:：]?$/i.test(sameLine)) {
    return sameLine.slice(-240);
  }
  let cursor = lineStart - 1;
  while (cursor > 0) {
    const previousStart = text.lastIndexOf('\n', cursor - 1) + 1;
    const line = text.slice(previousStart, cursor).trim();
    if (line.length > 0) {
      // A previous URL line is not a label for this URL; otherwise the first link's
      // "confirm" wording would misclassify an unrelated link listed right below it.
      return /https?:\/\//i.test(line) ? '' : line.slice(-240);
    }
    cursor = previousStart - 1;
  }
  return sameLine;
}

export { scanUrls as messageUrls } from '../redaction/url-compaction';

/**
 * Finds links that are explicitly framed as email confirmation/verification actions, ignoring
 * unrelated support/footer links that often follow them in the same message.
 */
function findConfirmationLinks(text: string): ConfirmationLinkMatch[] {
  const found: ConfirmationLinkMatch[] = [];
  const seen = new Set<string>();
  for (const match of scanUrls(text)) {
    const { url, start } = match;
    if (seen.has(url)) continue;
    const context = contextBeforeUrl(text, start);
    const pathAndQuery = url.replace(/^https?:\/\/[^/?#]+/i, '');
    const positive =
      CONFIRMATION_CONTEXT_RE.test(context) || CONFIRMATION_PATH_RE.test(pathAndQuery);
    const negative = isUnrelatedLink(pathAndQuery, context);
    if (!positive || negative) continue;
    seen.add(url);
    found.push(match);
  }
  return found;
}

export function confirmationUrlsInText(text: string): string[] {
  return findConfirmationLinks(text).map((link) => link.url);
}

/**
 * Returns every unique URL present in `text` except unrelated support/footer/unsubscribe links.
 * Lets the renderer turn verified source URLs into clickable Markdown links while still rejecting
 * invented or altered URLs from AI output.
 */
export function allowedSourceUrlsInText(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const { url, start } of scanUrls(text)) {
    if (seen.has(url)) continue;
    const context = contextBeforeUrl(text, start);
    const pathAndQuery = url.replace(/^https?:\/\/[^/?#]+/i, '');
    if (isUnrelatedLink(pathAndQuery, context)) continue;
    seen.add(url);
    found.push(url);
  }
  return found;
}

function linkTokenForMatch(
  field: 'title' | 'content',
  match: ConfirmationLinkMatch,
  reports: readonly FieldRedactionReport[],
): string | undefined {
  const spans = reports
    .filter((report) => report.field === field)
    .flatMap((report) => report.spans)
    .filter((span) => span.start < match.end && span.end > match.start)
    .sort((a, b) => a.start - b.start);
  if (spans.length === 0) return match.url;

  const covering = spans.find((span) => span.start <= match.start && span.end >= match.end);
  if (covering) return covering.placeholder;
  if (spans.some((span) => span.start < match.start || span.end > match.end)) return undefined;

  let token = '';
  let cursor = match.start;
  for (const span of spans) {
    token += match.url.slice(cursor - match.start, span.start - match.start);
    token += span.placeholder;
    cursor = span.end;
  }
  token += match.url.slice(cursor - match.start);
  return token;
}

function patchContainsLink(patch: AiPatch, url: string, token: string): boolean {
  const texts = [patch.title, patch.summary, ...patch.keyPoints, ...patch.actions];
  return texts.some((text) => {
    if (token !== url && text.includes(token)) return true;
    for (const match of scanUrls(text)) {
      if (match.url === url) return true;
    }
    return false;
  });
}

/**
 * Keeps an email confirmation/verification link in the structured summary when the model omits
 * it. Placeholder-safe text is appended before restoration so redacted URLs never leave the host
 * and the restored push still carries the exact original link. Existing links are never duplicated.
 */
export function includeConfirmationLinks(
  patch: AiPatch,
  reports: readonly FieldRedactionReport[],
  source: { title: string; content: string },
): AiPatch {
  const additions: string[] = [];
  const seenTokens = new Set<string>();
  const fields: Array<{ field: 'title' | 'content'; text: string }> = [
    { field: 'content', text: source.content },
    { field: 'title', text: source.title },
  ];
  for (const { field, text } of fields) {
    for (const match of findConfirmationLinks(text)) {
      const token = linkTokenForMatch(field, match, reports);
      if (!token || seenTokens.has(token)) continue;
      seenTokens.add(token);
      if (patchContainsLink(patch, match.url, token)) continue;
      additions.push(token);
    }
  }
  if (additions.length === 0) return patch;
  const appended = additions.join('\n');
  return {
    ...patch,
    summary: patch.summary.length > 0 ? `${patch.summary}\n${appended}` : appended,
  };
}

export function includeVerificationDetails(
  patch: AiPatch,
  reports: readonly FieldRedactionReport[],
  source: { title: string; content: string },
): AiPatch {
  return includeConfirmationLinks(includeVerificationCode(patch, reports), reports, source);
}

/** Keep a single unambiguous code available to summary-only routes, even when the model omits it. */
export function includeVerificationCode(
  patch: AiPatch,
  reports: readonly FieldRedactionReport[],
): AiPatch {
  let code: string | undefined;
  for (const report of reports) {
    if (report.field !== 'title' && report.field !== 'content') continue;
    for (const span of report.spans) {
      if (span.type !== 'OTP') continue;
      if (code && code !== span.placeholder) return patch;
      code = span.placeholder;
    }
  }
  if (!code || patch.summary.includes(code)) return patch;
  return { ...patch, summary: patch.summary ? `${patch.summary}\n${code}` : code };
}

/**
 * Restores every placeholder-bearing AI field from the per-request vault with char-level spans.
 */
export function restoreAiPatchDetailed(
  vault: PlaceholderVault,
  raw: AiPatch,
): { patch: AiPatch; detailed: RestoredAiPatchDetailed; corrupted: string[] } {
  const title = vault.restoreDetailed(raw.title);
  const summary = vault.restoreDetailed(raw.summary);
  const reason = vault.restoreDetailed(raw.reason);
  const keyPoints = raw.keyPoints.map((point) => vault.restoreDetailed(point));
  const actions = raw.actions.map((action) => vault.restoreDetailed(action));
  const tags = raw.tags.map((tag) => vault.restoreDetailed(tag));

  const corrupted = [
    ...title.corrupted,
    ...summary.corrupted,
    ...reason.corrupted,
    ...keyPoints.flatMap((point) => point.corrupted),
    ...actions.flatMap((action) => action.corrupted),
    ...tags.flatMap((tag) => tag.corrupted),
  ];

  const detailed: RestoredAiPatchDetailed = {
    title,
    summary,
    reason,
    keyPoints,
    actions,
    tags,
    corrupted,
  };

  return {
    patch: {
      ...raw,
      title: title.text,
      summary: summary.text,
      reason: reason.text,
      keyPoints: keyPoints.map((point) => point.text),
      actions: actions.map((action) => action.text),
      tags: tags.map((tag) => tag.text),
    },
    detailed,
    corrupted,
  };
}

/**
 * Restores every placeholder-bearing AI field from the per-request vault.
 */
export function restoreAiPatch(vault: PlaceholderVault, raw: AiPatch): RestoredAiPatch {
  const title = vault.restore(raw.title);
  const summary = vault.restore(raw.summary);
  const reason = vault.restore(raw.reason);
  const keyPoints = raw.keyPoints.map((point) => vault.restore(point));
  const actions = raw.actions.map((action) => vault.restore(action));
  const tags = raw.tags.map((tag) => vault.restore(tag));

  const corrupted = [
    ...title.corrupted,
    ...summary.corrupted,
    ...reason.corrupted,
    ...keyPoints.flatMap((point) => point.corrupted),
    ...actions.flatMap((action) => action.corrupted),
    ...tags.flatMap((tag) => tag.corrupted),
  ];

  return {
    patch: {
      ...raw,
      title: title.text,
      summary: summary.text,
      reason: reason.text,
      keyPoints: keyPoints.map((point) => point.text),
      actions: actions.map((action) => action.text),
      tags: tags.map((tag) => tag.text),
    },
    corrupted,
  };
}
