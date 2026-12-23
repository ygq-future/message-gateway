import type {
  AiProviderStats,
  AuditDedupMailbox,
  AuditDedupReference,
  AuditListItem,
  AuditStatus,
  MessageOutcome,
  RestoredSpan,
} from '@mg/shared/contracts';
import { DEFAULT_LISTEN_HOST, DEFAULT_PORTS } from '@mg/shared/defaults';
import type { DiffSegment, TranslateFn } from '@mg/ui';

export function auditOutcome(item: AuditListItem): MessageOutcome {
  if (item.deliveryOutcome) return item.deliveryOutcome.outcome;
  if (item.status === 'unrouted') return 'collected_only';
  if (item.status === 'dispatch_failed') return 'failed';
  return item.status === 'dispatched' ? 'dispatched' : 'ignored';
}

export const OUTCOME_TONE: Record<
  MessageOutcome,
  'success' | 'warning' | 'neutral' | 'danger' | 'info'
> = {
  collected_only: 'neutral',
  ignored: 'warning',
  dispatched: 'info',
  delivered: 'success',
  partial_delivered: 'warning',
  retrying: 'warning',
  failed: 'danger',
  result_unavailable: 'warning',
};

const AUDIT_STATUS_TONE: Record<
  AuditStatus,
  'success' | 'warning' | 'neutral' | 'danger' | 'info'
> = {
  dispatched: 'info',
  dispatch_failed: 'danger',
  deduplicated: 'neutral',
  unrouted: 'neutral',
  dropped: 'neutral',
  suppressed: 'neutral',
  ignored_topic: 'neutral',
  ai_should_notify_false: 'neutral',
  ai_urgency_filtered: 'neutral',
  ai_category_filtered: 'neutral',
  ai_condition_filtered: 'neutral',
};

export interface AuditStatusBadgeView {
  label: string;
  tone: 'success' | 'warning' | 'neutral' | 'danger' | 'info';
  /** True when the label reflects Chat Gateway delivery rather than Hub processing. */
  outcome: boolean;
}

/**
 * Picks the badge for one audit row: dispatched events show their live delivery outcome, while
 * filtered/dropped/unmatched events show the refined Hub processing status so post-rule filters
 * stay distinct from "no rule matched".
 */
export function auditStatusBadge(
  status: AuditStatus,
  outcome: MessageOutcome | undefined,
  t: TranslateFn,
  fastPathMatched?: boolean,
): AuditStatusBadgeView {
  if (status === 'dispatched') {
    const resolved = outcome ?? 'dispatched';
    return {
      label:
        resolved === 'delivered' && fastPathMatched
          ? t('hub.audits.outcome.deliveredFastPath')
          : t(`hub.audits.outcome.${resolved}`),
      tone: OUTCOME_TONE[resolved],
      outcome: true,
    };
  }
  return {
    label: t(`hub.audits.status.${status}`),
    tone: AUDIT_STATUS_TONE[status],
    outcome: false,
  };
}

const PLACEHOLDER_RE = /\{\{[A-Z_]+_[0-9a-f]+\}\}/g;
const FALLBACK_PUBLIC_ORIGIN = `http://${DEFAULT_LISTEN_HOST}:${DEFAULT_PORTS.webhookHubPublic}`;

let ingressBaseUrl: string | null = null;

/** Public ingress origin used by hook links when network settings have not loaded yet. */
export function fallbackIngressBaseUrl(): string {
  if (typeof window === 'undefined') return FALLBACK_PUBLIC_ORIGIN;
  return `${window.location.protocol}//${window.location.hostname}:${DEFAULT_PORTS.webhookHubPublic}`;
}

export function setIngressBaseUrl(baseUrl: string | null | undefined): void {
  ingressBaseUrl = baseUrl?.trim().replace(/\/+$/, '') || null;
}

export function getIngressBaseUrl(): string {
  return ingressBaseUrl ?? fallbackIngressBaseUrl();
}

export function hookUrlFor(baseUrl: string, key: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/hooks/${encodeURIComponent(key)}`;
}

export function publicHookUrl(key: string): string {
  return hookUrlFor(getIngressBaseUrl(), key);
}

/** Highlights every `{{TYPE_digest}}` placeholder inside an AI-safe string. */
export function placeholderSegments(text: string): DiffSegment[] {
  const segments: DiffSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(PLACEHOLDER_RE)) {
    const start = match.index;
    if (start > cursor) segments.push({ text: text.slice(cursor, start), kind: 'plain' });
    segments.push({
      text: match[0],
      kind: 'redacted',
      tag: match[0].slice(2, match[0].indexOf('_')),
    });
    cursor = start + match[0].length;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), kind: 'plain' });
  return segments;
}

/**
 * Aligns a locally restored string with the recorded restore spans so the DiffHighlight view can
 * mark exactly which characters came back from the per-request placeholder vault.
 */
export function restorationSegments(
  restoredText: string,
  spans: ReadonlyArray<RestoredSpan>,
): DiffSegment[] {
  const segments: DiffSegment[] = [];
  let rawCursor = 0;
  let restoredCursor = 0;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    const plainLength = Math.max(0, span.start - rawCursor);
    if (plainLength > 0) {
      segments.push({
        text: restoredText.slice(restoredCursor, restoredCursor + plainLength),
        kind: 'plain',
      });
      restoredCursor += plainLength;
    }
    segments.push({
      text: restoredText.slice(restoredCursor, restoredCursor + span.restoredLength),
      kind: 'restored',
      tag: span.type,
    });
    restoredCursor += span.restoredLength;
    rawCursor = span.end;
  }
  if (restoredCursor < restoredText.length) {
    segments.push({ text: restoredText.slice(restoredCursor), kind: 'plain' });
  }
  return segments;
}

function addressLabel(name: string | null | undefined, address: string | null | undefined): string {
  const cleanName = name?.trim() ?? '';
  const cleanAddress = address?.trim() ?? '';
  if (cleanName && cleanAddress && cleanName.toLowerCase() !== cleanAddress.toLowerCase())
    return `${cleanName} <${cleanAddress}>`;
  return cleanName || cleanAddress;
}

export function auditSenderLabel(item: {
  senderName: string | null;
  senderAddress: string | null;
}): string {
  return addressLabel(item.senderName, item.senderAddress);
}

export function auditRecipientLabel(item: {
  recipientName: string | null;
  recipientAddress: string | null;
}): string {
  return addressLabel(item.recipientName, item.recipientAddress);
}

export function auditDedupMailboxLabel(
  mailbox: Pick<AuditDedupMailbox, 'accountId' | 'name' | 'address'> | undefined,
): string {
  if (!mailbox) return '';
  return addressLabel(mailbox.name, mailbox.address) || mailbox.accountId;
}

export function auditDedupReferenceSender(reference: AuditDedupReference | undefined): string {
  if (!reference?.available) return '';
  return addressLabel(reference.senderName, reference.senderAddress);
}

export function auditDedupReferenceSubject(reference: AuditDedupReference | undefined): string {
  if (!reference?.available) return '';
  return reference.subject.trim();
}

export function auditSourceDetail(item: {
  sourceMailbox: string | null;
  sourceMailboxAddress?: string | null;
  sourceFolder: string | null;
  dedupMailbox?: AuditDedupMailbox;
}): string {
  if (item.dedupMailbox) {
    return [auditDedupMailboxLabel(item.dedupMailbox), item.sourceFolder]
      .map((part) => part?.trim() ?? '')
      .filter(Boolean)
      .join(' · ');
  }
  const mailbox = item.sourceMailbox?.trim();
  const address = item.sourceMailboxAddress?.trim();
  return [
    mailbox?.toLowerCase() === address?.toLowerCase() ? undefined : mailbox,
    address,
    item.sourceFolder,
  ]
    .map((part) => part?.trim() ?? '')
    .filter(Boolean)
    .join(' · ');
}

export interface AuditMessageDisplay {
  subject: string;
  subjectIsReference: boolean;
  sender: string;
  senderIsReference: boolean;
  /** Only the row's own recipient is ever used; never inferred from mailbox or first email. */
  recipient: string;
  mailbox: string;
  mailboxIsFromAccount: boolean;
  referenceAvailable: boolean;
  referenceMissing: boolean;
}

export type AuditMessageDisplayInput = Pick<
  AuditListItem,
  | 'subject'
  | 'senderName'
  | 'senderAddress'
  | 'recipientName'
  | 'recipientAddress'
  | 'sourceMailbox'
  | 'sourceMailboxAddress'
  | 'sourceFolder'
  | 'dedupReference'
  | 'dedupMailbox'
>;

export function auditMessageDisplay(item: AuditMessageDisplayInput): AuditMessageDisplay {
  const reference = item.dedupReference;
  const referenceAvailable = reference?.available === true;
  const referenceSubject = auditDedupReferenceSubject(reference);
  const referenceSender = auditDedupReferenceSender(reference);
  const ownSubject = item.subject.trim();
  const ownSender = auditSenderLabel(item);
  const subjectIsReference = ownSubject.length === 0 && referenceSubject.length > 0;
  const senderIsReference = ownSender.length === 0 && referenceSender.length > 0;
  return {
    subject: ownSubject || referenceSubject,
    subjectIsReference,
    sender: ownSender || referenceSender,
    senderIsReference,
    recipient: auditRecipientLabel(item),
    mailbox: auditSourceDetail(item),
    mailboxIsFromAccount: item.dedupMailbox !== undefined,
    referenceAvailable,
    referenceMissing: reference !== undefined && !reference.available,
  };
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Exact, locale-grouped counters; a lifetime total is never rounded away. */
export function formatCounter(value: number, locale: string): string {
  const safe = Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(safe);
}

export interface TokenCountDisplay {
  /** Compact K/M/B value for tables and badges. */
  compact: string;
  /** Locale-grouped exact value for tooltips and assistive labels. */
  exact: string;
}

const TOKEN_UNITS = [
  { threshold: 1_000_000_000, suffix: 'B' },
  { threshold: 1_000_000, suffix: 'M' },
  { threshold: 1_000, suffix: 'K' },
] as const;

/**
 * Formats an AI token total with K/M/B thresholds while keeping the exact value available.
 * Rounding that would reach 1000 of a unit is promoted to the next unit instead of showing
 * `1000K` or `1000M`.
 */
export function formatTokenCount(value: number, locale: string): TokenCountDisplay {
  const safe = Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
  const exact = formatCounter(safe, locale);
  if (safe < TOKEN_UNITS[TOKEN_UNITS.length - 1]!.threshold) return { compact: exact, exact };
  const startIndex = TOKEN_UNITS.findIndex((unit) => safe >= unit.threshold);
  const compactAt = (index: number): string => {
    const unit = TOKEN_UNITS[index]!;
    const scaled = Math.round((safe / unit.threshold) * 10) / 10;
    if (scaled >= 1000 && index > 0) return compactAt(index - 1);
    return `${scaled.toFixed(1).replace(/\.0$/, '')}${unit.suffix}`;
  };
  return { compact: compactAt(startIndex), exact };
}

/** Total token usage, deriving the total from input + output only when the provider omitted it. */
export function aiTokenTotal(
  usage:
    { promptTokens?: number; completionTokens?: number; totalTokens?: number } | null | undefined,
): number {
  if (!usage) return 0;
  return usage.totalTokens ?? (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0);
}

export interface ProviderStatsView {
  analysisCount: string;
  totalTokens: string;
  totalTokensExact: string;
  successPercent: string | undefined;
  successTone: 'success' | 'warning' | 'danger' | undefined;
  /** True when the node has never received a counted request. */
  empty: boolean;
}

/**
 * Display projection for one node's counters. Attempts and tokens are independent totals: a failed
 * request still consumes input tokens, so neither number is derived from the other.
 */
export function providerStatsView(stats: AiProviderStats, locale: string): ProviderStatsView {
  const rate =
    stats.analysisCount > 0 ? Math.round((stats.successCount / stats.analysisCount) * 100) : null;
  const tokens = formatTokenCount(stats.totalTokens, locale);
  return {
    analysisCount: formatCounter(stats.analysisCount, locale),
    totalTokens: tokens.compact,
    totalTokensExact: tokens.exact,
    successPercent: rate === null ? undefined : `${rate}%`,
    successTone:
      rate === null ? undefined : rate >= 90 ? 'success' : rate >= 50 ? 'warning' : 'danger',
    empty: stats.analysisCount === 0,
  };
}

/** Clamp an offset to the last non-empty page (or the first page when empty). */
export function normalizeListOffset(offset: number, total: number, pageSize: number): number {
  if (total <= 0) return 0;
  const lastPageOffset = Math.floor((total - 1) / pageSize) * pageSize;
  return Math.min(Math.max(0, offset), lastPageOffset);
}

/** Parse a user-entered 1-based page number and clamp it into [1, pages]. */
export function parseJumpPage(raw: string, pages: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(Math.max(1, pages), Math.max(1, parsed));
}
