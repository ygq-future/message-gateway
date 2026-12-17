import type { MailDedupMatch } from '@mg/shared';
import type { AiPatch, AiTokenUsage } from '../ai/types';
import type { AiPipelinePolicy, AiPipelineStatus } from '../ai/pipeline';
import type { PlaceholderType } from '../redaction/types';
import type { MatchedRuleSummary } from '../routing/engine';

export const AUDIT_STATUSES = [
  'dispatched',
  'suppressed',
  'dropped',
  'dispatch_failed',
  'unrouted',
  'deduplicated',
] as const;
export type AuditStatus = (typeof AUDIT_STATUSES)[number];

export interface AuditIngressStage {
  origin: 'hook' | 'internal';
  sourceKey: string;
  sourceId?: string;
  clientIp?: string;
  contentType?: string | null;
  dedupKey?: string;
  receivedAt: string;
  bodyBytes: number;
  headers: Record<string, string>;
  rawPayload: 'retained' | 'disabled' | 'omitted';
  rawPayloadTruncated: boolean;
}

export interface AuditEventSnapshot {
  eventId: string;
  idempotencyKey: string;
  sourceType: string;
  sourceKey: string;
  occurredAt: string;
  receivedAt: string;
  sender: { name?: string; address?: string; platformId?: string };
  title: string;
  content: string;
  tags: string[];
  metadata: Record<string, unknown>;
}

export interface AuditRedactionHit {
  field: string;
  start: number;
  end: number;
  type: PlaceholderType;
  placeholder: string;
  ruleId: string;
  ruleKey: string;
}

export interface AuditNormalizedStage {
  event: AuditEventSnapshot;
}

export const AUDIT_RESTORATION_STATUSES = [
  'none',
  'complete',
  'partial',
  'expired',
  'unavailable',
] as const;
export type AuditRestorationStatus = (typeof AUDIT_RESTORATION_STATUSES)[number];

/** Operator-facing summary of automatic placeholder restoration for one audit display copy. */
export interface AuditRestorationSummary {
  status: AuditRestorationStatus;
  /** Placeholder occurrences replaced with their decrypted source value in this response. */
  restored: number;
  /** Placeholder occurrences left redacted because the mapping retention window closed. */
  expired: number;
  /** Placeholder occurrences left redacted because no usable mapping exists. */
  unavailable: number;
}

export interface AuditRedactionStage {
  totalHits: number;
  byType: Record<string, number>;
  byField: Record<string, number>;
  hits: AuditRedactionHit[];
}

export interface AuditAiStage {
  status: AiPipelineStatus;
  policy: AiPipelinePolicy;
  aiEnabled: boolean;
  externalRequestMade: boolean;
  latencyMs: number;
  providerId?: string;
  tokenUsage?: AiTokenUsage;
  /** Placeholder-safe provider output; restored values are never written to disk. */
  output?: AiPatch;
  fallbackApplied: boolean;
  fallbackReason?: string;
  error?: string;
}

export interface AuditRouteOutcome {
  ruleId: string;
  ruleName: string;
  channelAlias: string;
  channelAliases?: string[];
  status: 'dispatched' | 'deduplicated' | 'dropped' | 'failed';
  dispatchId?: string;
  acceptedCount?: number;
  deduplicatedCount?: number;
  urgency?: AiPatch['urgency'];
  reason?: string;
}

export interface AuditRoutingStage {
  suppressed: boolean;
  suppressionReason?: string;
  matchedRules: MatchedRuleSummary[];
  routes: AuditRouteOutcome[];
  /** Present when the event was skipped because its mail body matched an earlier event. */
  dedup?: MailDedupMatch;
}

export interface EventAuditRecord {
  id: string;
  eventId: string;
  sourceKey: string;
  sourceType: string | null;
  origin: 'hook' | 'internal';
  status: AuditStatus;
  aiStatus: AiPipelineStatus;
  occurredAt: string;
  receivedAt: string;
  ingress: AuditIngressStage;
  normalized: AuditNormalizedStage;
  redaction: AuditRedactionStage;
  ai: AuditAiStage;
  routing: AuditRoutingStage;
  hasRawPayload: boolean;
  rawPayloadExpiresAt: number | null;
  createdAt: number;
  restoration?: AuditRestorationSummary;
}

export interface EventAuditListItem {
  id: string;
  eventId: string;
  sourceKey: string;
  sourceType: string | null;
  origin: 'hook' | 'internal';
  status: AuditStatus;
  aiStatus: AiPipelineStatus;
  occurredAt: string;
  receivedAt: string;
  createdAt: number;
  hasRawPayload: boolean;
  /** Placeholder-safe message subject from the redacted normalized snapshot. */
  subject: string;
  senderName: string | null;
  senderAddress: string | null;
  /** Source mailbox/folder metadata from the redacted normalized snapshot. */
  sourceMailbox: string | null;
  sourceFolder: string | null;
  restoration?: AuditRestorationSummary;
}
