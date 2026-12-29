import type { MailDedupMatch } from '@mg/shared';
import type { AiPatch, AiTokenUsage } from '../ai/types';
import type { AiPipelinePolicy, AiPipelineStatus } from '../ai/pipeline';
import type { PlaceholderType } from '../redaction/types';
import type { MatchedRuleSummary } from '../routing/engine';

import {
  AUDIT_FILTER_STATUSES,
  type AuditDedupMailbox,
  type AuditDedupReference,
  type AuditFilterStatus,
  type AuditStatus,
  type FastPathLayer,
  type FastPathSummary,
} from '@mg/shared/contracts';
export {
  AUDIT_FILTER_STATUSES,
  AUDIT_STATUSES,
  type AuditDedupMailbox,
  type AuditDedupReference,
  type AuditStatus,
} from '@mg/shared/contracts';

export function isAuditFilterStatus(
  status: string | null | undefined,
): status is AuditFilterStatus {
  return (
    status !== null &&
    status !== undefined &&
    (AUDIT_FILTER_STATUSES as readonly string[]).includes(status)
  );
}

/** Refined audit status for a suppressed event; unknown or legacy reasons stay generic. */
export function auditStatusForSuppressionReason(reason: string | null | undefined): AuditStatus {
  return isAuditFilterStatus(reason) ? reason : 'suppressed';
}

export interface AuditPipelineTrace {
  outboxEnqueuedAt?: string;
  outboxWaitMs?: number;
  hubStartedAt: string;
  hubFinishedAt: string;
  pipelineDurationMs: number;
  preProcessMs?: number;
  routingMs?: number;
  dispatchMs?: number;
}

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
  rawPayload: 'retained' | 'omitted';
  rawPayloadTruncated: boolean;
  trace?: AuditPipelineTrace;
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

export interface AuditRedactionStage {
  totalHits: number;
  byType: Record<string, number>;
  byField: Record<string, number>;
  hits: AuditRedactionHit[];
}

export type AuditFastPathStage = FastPathSummary;

export interface AuditAiAttempt {
  providerId: string;
  providerName: string;
  model: string;
  status: AiPipelineStatus;
  apiLatencyMs: number;
  error?: string;
}

export interface AuditAiStage {
  status: AiPipelineStatus;
  policy: AiPipelinePolicy;
  aiEnabled: boolean;
  externalRequestMade: boolean;
  latencyMs: number;
  startedAt?: string;
  finishedAt?: string;
  redactionMs?: number;
  redactionReused?: boolean;
  apiLatencyMs?: number;
  restoreMs?: number;
  providerId?: string;
  providerName?: string;
  model?: string;
  attempts?: AuditAiAttempt[];
  tokenUsage?: AiTokenUsage;
  output?: AiPatch;
  /** Original response for the AI request comparison view. */
  providerOutput?: AiPatch;
  fallbackApplied: boolean;
  fallbackReason?: string;
  error?: string;
  fastPath?: AuditFastPathStage;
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
  sourceName?: string | null;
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
  createdAt: number;
}

export interface EventAuditListItem {
  id: string;
  eventId: string;
  sourceKey: string;
  sourceName?: string | null;
  sourceType: string | null;
  origin: 'hook' | 'internal';
  status: AuditStatus;
  aiStatus: AiPipelineStatus;
  occurredAt: string;
  receivedAt: string;
  createdAt: number;
  hasRawPayload: boolean;
  subject: string;
  senderName: string | null;
  senderAddress: string | null;
  recipientName: string | null;
  recipientAddress: string | null;
  sourceMailbox: string | null;
  sourceMailboxAddress: string | null;
  sourceFolder: string | null;
  /** Mailbox account id stored on the event metadata, when present. */
  sourceAccountId: string | null;
  /** Reference metadata from the first email; present only on deduplicated rows. */
  dedupReference?: AuditDedupReference;
  /** Actual collecting mailbox resolved from the duplicate row's accountId. */
  dedupMailbox?: AuditDedupMailbox;
  /** True when Layer 0 or Layer 1 fast-path bypassed Chat AI for this event. */
  fastPathMatched?: boolean;
  /** Fast-path layer that matched, when `fastPathMatched` is true. */
  fastPathLayer?: FastPathLayer;
}
