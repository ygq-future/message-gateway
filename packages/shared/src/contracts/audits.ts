import type {
  AiFailureFallback,
  AiMode,
  AiPipelinePolicy,
  AiPipelineStatus,
  AiUrgency,
  RoutingContentPreset,
  RoutingMode,
  RoutingRuleInput,
} from './ai-routing';
import type { AuditStatus } from './hub-defaults';
import type {
  MessageDeliveryOutcomeSummary,
  PlaceholderType,
  RedactionSpanReport,
  SourceType,
} from './hub-types';
import type { CanonicalEvent, MailDedupMatch } from './index';
import type { FastPathLayer, FastPathSummary } from './systemone';

export interface AuditDedupMailbox {
  accountId: string;
  name: string | null;
  address: string | null;
}

export interface AuditDedupReference {
  mailbox?: AuditDedupMailbox;
  eventId: string;
  /** False when the original audit row is no longer retained. */
  available: boolean;
  subject: string;
  senderName: string | null;
  senderAddress: string | null;
}

export interface AuditListItem {
  id: string;
  eventId: string;
  sourceKey: string;
  /** Human-readable webhook source name resolved from `sources`, when available. */
  sourceName?: string | null;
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
  recipientName: string | null;
  recipientAddress: string | null;
  sourceMailbox: string | null;
  sourceMailboxAddress: string | null;
  sourceFolder: string | null;
  /** Mailbox account id stored on the event metadata, when present. */
  sourceAccountId?: string | null;
  /** Reference metadata from the first email; present only on deduplicated rows. */
  dedupReference?: AuditDedupReference;
  /** Actual collecting mailbox resolved from the duplicate row's accountId. */
  dedupMailbox?: AuditDedupMailbox;
  deliveryOutcome?: MessageDeliveryOutcomeSummary;
  /** True when Layer 0 or Layer 1 fast-path bypassed Chat AI for this event. */
  fastPathMatched?: boolean;
  /** Fast-path layer that matched, when `fastPathMatched` is true. */
  fastPathLayer?: FastPathLayer;
}

export interface AuditSpanHit {
  field: string;
  start: number;
  end: number;
  type: PlaceholderType;
  placeholder: string;
  ruleId: string;
  ruleKey: string;
}

export interface MatchedRuleSummary {
  id: string;
  name: string;
  priority: number;
  stopOnMatch: boolean;
  mode?: RoutingMode;
  aiPolicy: AiPipelinePolicy;
  aiFailureFallback: AiFailureFallback;
  channelAlias: string;
  channelAliases?: string[];
  contentPreset?: RoutingContentPreset;
}

export interface AiPatch {
  shouldNotify: boolean;
  urgency: AiUrgency;
  category: string;
  /** Short structured headline; empty when the model omitted it. */
  title: string;
  summary: string;
  /** Optional structured enrichment; empty arrays when absent. */
  keyPoints: string[];
  actions: string[];
  reason: string;
  tags: string[];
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

export interface AuditAiAttempt {
  providerId: string;
  providerName: string;
  model: string;
  status: AiPipelineStatus;
  apiLatencyMs: number;
  error?: string;
}

export interface AuditRecord extends AuditListItem {
  ingress: {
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
  };
  normalized: { event: CanonicalEvent };
  redaction: {
    totalHits: number;
    byType: Record<string, number>;
    byField: Record<string, number>;
    hits: AuditSpanHit[];
  };
  ai: {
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
    tokenUsage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
    output?: AiPatch;
    fallbackApplied: boolean;
    fallbackReason?: string;
    error?: string;
    fastPath?: FastPathSummary;
  };
  routing: {
    suppressed: boolean;
    suppressionReason?: string;
    matchedRules: MatchedRuleSummary[];
    routes: Array<{
      ruleId: string;
      ruleName: string;
      channelAlias: string;
      channelAliases?: string[];
      status: 'dispatched' | 'deduplicated' | 'dropped' | 'failed';
      dispatchId?: string;
      acceptedCount?: number;
      deduplicatedCount?: number;
      urgency?: AiUrgency;
      reason?: string;
    }>;
    dedup?: MailDedupMatch;
  };
}

export interface RestoredSpan {
  start: number;
  end: number;
  placeholder: string;
  type: PlaceholderType;
  restoredLength: number;
}

export interface RestoreDetailedResult {
  text: string;
  restoredCount: number;
  corrupted: string[];
  spans: RestoredSpan[];
}

export interface FieldRedactionReport {
  field: 'title' | 'content' | 'sender.name' | 'sender.address' | 'sender.platformId';
  spans: RedactionSpanReport[];
}

export interface AiSafeEventPayload {
  eventId: string;
  sourceType: SourceType;
  sourceKey: string;
  occurredAt: string;
  receivedAt: string;
  title: string;
  content: string;
  sender: { name?: string; address?: string; platformId?: string };
}

export interface PushPreview extends MatchedRuleSummary {
  wouldDispatch: boolean;
  dispatchId: string;
  content?: string;
  urgency?: AiUrgency;
  reason?: string;
  /** True when a smart/summary preset fell back to the plain original because AI was unavailable. */
  fallbackApplied?: boolean;
}

export interface DryRunResult {
  ok: true;
  sourceKey: string;
  sourceName: string;
  aiMode: AiMode;
  importedFromAuditId: string | null;
  warnings: string[];
  stages: {
    ingress: {
      origin: 'hook' | 'internal';
      sourceKey: string;
      sourceName: string;
      contentType: string | null;
      receivedAt: string;
      bodyBytes: number;
      rawPayload: 'provided' | 'missing';
      headers: Record<string, string>;
    };
    normalized: { event: CanonicalEvent };
    redaction: {
      aiSafePayload: AiSafeEventPayload | null;
      reports: FieldRedactionReport[];
      totalHits: number;
    };
    ai: {
      status: AiPipelineStatus;
      policy: AiPipelinePolicy;
      providerId: string | null;
      latencyMs: number;
      externalRequestMade: boolean;
      tokenUsage: {
        promptTokens?: number;
        completionTokens?: number;
        totalTokens?: number;
      } | null;
      rawOutput: AiPatch | null;
      output: AiPatch | null;
      error: string | null;
    };
    routing: {
      suppressed: boolean;
      suppressionReason: string | null;
      matchedRules: MatchedRuleSummary[];
      previews: PushPreview[];
    };
  };
  restoration: {
    summary: RestoreDetailedResult | null;
    reason: RestoreDetailedResult | null;
    tags: RestoreDetailedResult[];
  };
}

export interface DryRunInput {
  sourceKey?: string;
  auditId?: string;
  rawBody?: string;
  headers?: Record<string, string>;
  aiMode: AiMode;
  mockPatch?: Partial<AiPatch>;
  /** Unsaved drawer draft; when present it is the only rule evaluated so its push can be previewed. */
  draftRule?: RoutingRuleInput & { id?: string };
}
