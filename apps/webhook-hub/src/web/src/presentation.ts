import { DEFAULT_LISTEN_HOST, DEFAULT_PORTS } from '@mg/shared/defaults';
import type { DiffSegment } from '@mg/ui';
import {
  hubApi,
  type AiProviderStats,
  type AuditListItem,
  type MessageOutcome,
  type RestoredSpan,
} from './api';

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

/**
 * Reads the persisted LAN/all-IPv4/advertised ingress address once per page load so source URLs
 * and QR codes reflect the actual public listener instead of the admin console's hostname.
 */
export async function refreshIngressBaseUrl(): Promise<string> {
  const response = await hubApi.getNetwork();
  setIngressBaseUrl(response.network.publicBaseUrl);
  return response.network.publicBaseUrl;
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

export function auditSenderLabel(item: {
  senderName: string | null;
  senderAddress: string | null;
}): string {
  const name = item.senderName?.trim() ?? '';
  const address = item.senderAddress?.trim() ?? '';
  if (name && address) return `${name} <${address}>`;
  return name || address;
}

export function auditSourceDetail(item: {
  sourceMailbox: string | null;
  sourceFolder: string | null;
}): string {
  return [item.sourceMailbox, item.sourceFolder]
    .map((part) => part?.trim() ?? '')
    .filter(Boolean)
    .join(' · ');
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

export interface ProviderStatsView {
  analysisCount: string;
  totalTokens: string;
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
  return {
    analysisCount: formatCounter(stats.analysisCount, locale),
    totalTokens: formatCounter(stats.totalTokens, locale),
    successPercent: rate === null ? undefined : `${rate}%`,
    successTone:
      rate === null ? undefined : rate >= 90 ? 'success' : rate >= 50 ? 'warning' : 'danger',
    empty: stats.analysisCount === 0,
  };
}
