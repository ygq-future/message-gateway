import { DEFAULT_PUSH } from '@mg/shared/defaults';
import { randomUUID } from 'node:crypto';
import {
  encryptSecret,
  pushDispatchRequestSchema,
  type CanonicalEvent,
  type RuntimeSecrets,
  type ServiceLogger,
} from '@mg/shared';
import type { AiPipelineResult } from '../ai/pipeline';
import { ignoreTerms, knownAiCategory, type AiPolicy } from '@mg/shared/contracts';
import { getAiPolicy } from '../ai/providers';
import type { SystemOneClassificationResult } from '../ai/systemone';
import type { PreparedAiRedaction } from '../redaction/ai-safe-event';
import type { FieldRedactionReport } from '../redaction/types';
import type { AnalyzeEventOptions } from '../runtime';
import {
  auditStatusForSuppressionReason,
  type AuditAiStage,
  type AuditFastPathStage,
  type AuditRouteOutcome,
  type AuditStatus,
} from '../audit/types';
import { auditSnapshot, sanitizeAuditHeaders, summarizeRedactionHits } from '../audit/privacy';
import { auditRawPayloadAad, insertEventAudit } from '../audit/store';
import { RAW_PAYLOAD_BODY_CAP_BYTES } from '@mg/shared/contracts';
import { describeError } from '../errors';
import type { WebhookHubDbHandle } from '../db';
import type { ChatGatewayPort } from '../runtime';
import {
  describeMatchedRule,
  deterministicDispatchId,
  matchesStaticConditions,
  renderRulePush,
  resolveRoutingAiPolicy,
  resolveRuleDeliveryAction,
  selectRoutes,
} from '../routing/engine';
import { getPushLocale } from '../routing/locale';
import { triageLocalEvent } from '../routing/otp-detection';
import { isSourceNotificationPaused, sourceRefFromEvent } from '../routing/source-binding';
import { listEnabledRoutingRules } from '../routing/store';
import type { RoutingAiPolicy, RoutingRule } from '../routing/types';
import { findSourceByKey } from '../sources/repository';
import { getInternalMailRetention, getSystemOneConfig } from '../settings';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface EventProcessingContext {
  origin: 'hook' | 'internal';
  sourceKey: string;
  sourceId?: string;
  receivedAt: string;
  clientIp?: string;
  dedupKey?: string;
  rawBody?: Buffer;
  contentType?: string | null;
  headers?: Record<string, string>;
}

export interface EventProcessorDeps {
  db: WebhookHubDbHandle;
  secrets: RuntimeSecrets;
  logger: ServiceLogger;
  now: () => number;
  gateway: ChatGatewayPort;
  analyzeEvent(event: CanonicalEvent, options?: AnalyzeEventOptions): Promise<AiPipelineResult>;
  classifyFastPath?(
    event: CanonicalEvent,
    options?: { retainRedaction?: boolean },
  ): Promise<SystemOneClassificationResult>;
}

export interface EventProcessingResult {
  auditId: string;
  status: AuditStatus;
  aiStatus: AiPipelineResult['status'];
  matchedRuleCount: number;
  routeCount: number;
}

async function analyzeSafely(
  deps: EventProcessorDeps,
  event: CanonicalEvent,
  policy: RoutingAiPolicy,
  promptPolicy: AiPolicy,
  preparedRedaction?: PreparedAiRedaction,
): Promise<AiPipelineResult> {
  try {
    return await deps.analyzeEvent(event, {
      policy,
      promptPolicy,
      ...(preparedRedaction ? { preparedRedaction } : {}),
    });
  } catch (err) {
    deps.logger.error('routing', 'AI analysis threw unexpectedly; forwarding original', {
      sourceKey: event.sourceKey,
      eventId: event.eventId,
      error: err,
    });
    return {
      status: 'request_error',
      policy,
      aiEnabled: true,
      externalRequestMade: false,
      latencyMs: 0,
      error: describeError(err),
    };
  }
}

function canFastPathCandidates(candidates: readonly RoutingRule[]): boolean {
  return candidates.every((rule) => {
    if (rule.conditions.aiShouldNotify === false) return false;
    const excluded = rule.conditions.aiExcludedCategories;
    if (!excluded?.length) return true;
    return !excluded.some((entry) => {
      const category = knownAiCategory(entry);
      return category === 'verification' || category === 'security';
    });
  });
}

function buildFastPathStageFromSystemOne(
  result: SystemOneClassificationResult,
): AuditFastPathStage {
  const decision = result.decision;
  return {
    layer: 'systemone',
    matched: result.matched,
    ...(result.reason ? { reason: result.reason } : {}),
    latencyMs: result.latencyMs,
    ...(result.redactionMs !== undefined ? { redactionMs: result.redactionMs } : {}),
    ...(result.apiLatencyMs !== undefined ? { apiLatencyMs: result.apiLatencyMs } : {}),
    ...(decision
      ? {
          model: decision.model,
          instantVerifyProbability: decision.instantVerifyProbability,
          urgentSecurityProbability: decision.urgentSecurityProbability,
          kind: decision.kind,
          kindConfidence: decision.kindConfidence,
        }
      : {}),
    ...(result.error ? { error: result.error } : {}),
  };
}

function buildAiStage(
  result: AiPipelineResult,
  aiFailure: boolean,
  fastPath?: AuditFastPathStage,
): AuditAiStage {
  return {
    status: result.status,
    policy: result.policy,
    aiEnabled: result.aiEnabled,
    externalRequestMade: result.externalRequestMade,
    latencyMs: result.latencyMs,
    ...(result.providerId ? { providerId: result.providerId } : {}),
    ...(result.tokenUsage ? { tokenUsage: result.tokenUsage } : {}),
    ...(result.patch ? { output: result.patch } : {}),
    ...(result.rawPatch &&
    result.externalRequestMade &&
    result.reports?.some((report) => report.spans.length)
      ? { providerOutput: result.rawPatch }
      : {}),
    fallbackApplied: aiFailure,
    ...(aiFailure ? { fallbackReason: result.error ?? `AI status: ${result.status}` } : {}),
    ...(result.error ? { error: result.error } : {}),
    ...(fastPath ? { fastPath } : {}),
  };
}

/**
 * Resolves the final audit status. Any delivered route wins over filtered, dropped or failed
 * routes; a specific filter reason keeps its own status, and `unrouted` is reserved for events
 * that matched no rule at all (selectRoutes marks every post-rule filter as suppressed).
 */
function resolveAuditStatus(
  suppressed: boolean,
  suppressionReason: string | undefined,
  outcomes: readonly AuditRouteOutcome[],
): AuditStatus {
  if (
    outcomes.some((outcome) => outcome.status === 'dispatched' || outcome.status === 'deduplicated')
  ) {
    return 'dispatched';
  }
  if (outcomes.some((outcome) => outcome.status === 'failed')) return 'dispatch_failed';
  if (outcomes.some((outcome) => outcome.status === 'dropped')) return 'dropped';
  if (suppressed) return auditStatusForSuppressionReason(suppressionReason);
  return 'unrouted';
}

export async function processEvent(
  deps: EventProcessorDeps,
  event: CanonicalEvent,
  context: EventProcessingContext,
): Promise<EventProcessingResult> {
  const nowMs = deps.now();
  const auditId = randomUUID();
  const source =
    context.origin === 'internal' ? undefined : findSourceByKey(deps.db, context.sourceKey);
  const retention =
    context.origin === 'internal'
      ? getInternalMailRetention(deps.db, context.sourceKey)
      : source
        ? { retainRawPayload: source.retainRawPayload, rawRetentionDays: source.rawRetentionDays }
        : undefined;
  const bodyBytes = context.rawBody?.byteLength ?? 0;
  const rawPayloadTruncated = bodyBytes > RAW_PAYLOAD_BODY_CAP_BYTES;
  let rawPayloadEnc: string | null = null;
  let rawPayloadExpiresAt: number | null = null;
  let rawPayloadState: 'retained' | 'disabled' | 'omitted' = 'disabled';
  if (retention?.retainRawPayload && context.rawBody) {
    const capped = context.rawBody.subarray(0, RAW_PAYLOAD_BODY_CAP_BYTES);
    rawPayloadEnc = encryptSecret(
      capped.toString('base64'),
      deps.secrets.encryptKey,
      auditRawPayloadAad(auditId),
    );
    rawPayloadExpiresAt = nowMs + retention.rawRetentionDays * DAY_MS;
    rawPayloadState = 'retained';
  } else if (context.rawBody) {
    rawPayloadState = 'omitted';
  }

  const sourceRef = sourceRefFromEvent(event, context.origin);
  if (isSourceNotificationPaused(deps.db, sourceRef)) {
    insertEventAudit(deps.db, {
      id: auditId,
      eventId: event.eventId,
      sourceKey: event.sourceKey,
      sourceType: event.sourceType,
      origin: context.origin,
      status: 'suppressed',
      aiStatus: 'skipped',
      occurredAt: event.occurredAt,
      receivedAt: event.receivedAt,
      ingress: {
        origin: context.origin,
        sourceKey: context.sourceKey,
        ...(context.sourceId ? { sourceId: context.sourceId } : {}),
        ...(context.clientIp ? { clientIp: context.clientIp } : {}),
        contentType: context.contentType ?? null,
        ...(context.dedupKey ? { dedupKey: context.dedupKey } : {}),
        receivedAt: context.receivedAt,
        bodyBytes,
        headers: sanitizeAuditHeaders(context.headers),
        rawPayload: rawPayloadState,
        rawPayloadTruncated,
      },
      normalized: { event: auditSnapshot(event) },
      redaction: summarizeRedactionHits(),
      ai: buildAiStage(
        {
          status: 'skipped',
          policy: 'skip_fast_path',
          aiEnabled: false,
          externalRequestMade: false,
          latencyMs: 0,
        },
        false,
      ),
      routing: {
        suppressed: true,
        suppressionReason: 'source_notifications_paused',
        matchedRules: [],
        routes: [],
      },
      rawPayloadEnc,
      rawPayloadExpiresAt,
      createdAt: nowMs,
    });
    return {
      auditId,
      status: 'suppressed',
      aiStatus: 'skipped',
      matchedRuleCount: 0,
      routeCount: 0,
    };
  }

  const rules = listEnabledRoutingRules(deps.db);
  const matchOptions = { internal: context.origin === 'internal' };
  const pushLocale = getPushLocale(deps.db);
  const renderContext = { locale: pushLocale, ...(source ? { sourceName: source.name } : {}) };
  const candidates = rules.filter((rule) =>
    matchesStaticConditions(event, rule.conditions, matchOptions),
  );
  const promptPolicy = candidates.length ? getAiPolicy(deps.db) : undefined;
  const terms = promptPolicy ? ignoreTerms(promptPolicy.ignoreWords) : [];
  const aiPolicy = resolveRoutingAiPolicy(candidates);

  let fastPath: AuditFastPathStage | undefined;
  let fastPathReports: FieldRedactionReport[] | undefined;
  let fastPathExternalRequest = false;
  let preparedRedaction: PreparedAiRedaction | undefined;
  let fastPathMatched: boolean;
  let aiResult: AiPipelineResult;
  try {
    if (promptPolicy && aiPolicy === 'inherit' && canFastPathCandidates(candidates)) {
      const systemOneConfig = getSystemOneConfig(deps.db, deps.secrets.encryptKey);
      const systemOneReady =
        systemOneConfig.enabled && systemOneConfig.qualified && deps.classifyFastPath !== undefined;
      const triage = triageLocalEvent(event, {
        routeSecurityAlerts: systemOneConfig.routeSecurityAlerts,
      });
      if (triage.decision === 'direct') {
        fastPath = {
          layer: 'local',
          matched: true,
          reason: triage.reason,
          latencyMs: 0,
        };
      } else if (triage.decision === 'chat') {
        if (systemOneReady) {
          fastPath = {
            layer: 'local',
            matched: false,
            reason: triage.reason,
            latencyMs: 0,
          };
        }
      } else if (systemOneReady && deps.classifyFastPath) {
        const classification = await deps.classifyFastPath(event, { retainRedaction: true });
        fastPath = buildFastPathStageFromSystemOne(classification);
        fastPathReports = classification.reports;
        fastPathExternalRequest = classification.externalRequestMade;
        preparedRedaction = classification.preparedRedaction;
        if (classification.error) {
          deps.logger.warn(
            'routing',
            'System One classification failed; falling through to Chat AI',
            {
              sourceKey: event.sourceKey,
              eventId: event.eventId,
              code: 'systemone_failed',
            },
          );
        }
      }
    }

    fastPathMatched = fastPath?.matched === true;
    aiResult =
      !promptPolicy || aiPolicy === 'skip_fast_path' || fastPathMatched
        ? {
            status: 'skipped' as const,
            policy: aiPolicy,
            aiEnabled: false,
            externalRequestMade: fastPathExternalRequest,
            latencyMs: fastPathMatched ? (fastPath?.latencyMs ?? 0) : 0,
            ...(fastPathReports ? { reports: fastPathReports } : {}),
          }
        : await analyzeSafely(deps, event, aiPolicy, promptPolicy, preparedRedaction);
  } finally {
    preparedRedaction?.vault.destroy();
  }

  const patch = aiResult.status === 'ok' ? aiResult.patch : undefined;
  const aiSucceeded = aiResult.status === 'ok';
  const aiFailed = !aiSucceeded && aiResult.status !== 'skipped';
  const { suppressed, suppressionReason, matchedRules } = selectRoutes(
    candidates,
    event,
    aiSucceeded ? 'ok' : aiResult.status === 'skipped' ? 'skipped' : 'failed',
    patch ?? aiResult.rawPatch,
    { ...matchOptions, hasIgnoreTerms: terms.length > 0 },
  );

  const outcomes: AuditRouteOutcome[] = [];
  const dispatchedRuleKeys = new Set<string>();
  let aiFallbackTriggered = false;
  for (const rule of matchedRules) {
    const action = fastPathMatched ? 'dispatch' : resolveRuleDeliveryAction(rule, aiSucceeded);
    if (action === 'drop' || action === 'pause') {
      outcomes.push({
        ruleId: rule.id,
        ruleName: rule.name,
        channelAlias: rule.targetChannelAlias,
        channelAliases: rule.targetChannelAliases,
        status: 'dropped',
        reason: action === 'drop' ? 'ai_failure_fallback_drop' : 'ai_unavailable_paused',
      });
      continue;
    }

    const aliasKey = [...rule.targetChannelAliases].sort().join(',');
    if (dispatchedRuleKeys.has(aliasKey)) continue;
    dispatchedRuleKeys.add(aliasKey);

    if (action === 'fallback_original') aiFallbackTriggered = true;

    const forceOriginal = action === 'fallback_original' || fastPathMatched;
    // Forward the original event (never the placeholder-redacted AI-safe copy) on fallback or fast-path.
    const rendered = renderRulePush(rule, event, patch, {
      ...renderContext,
      ...(forceOriginal ? { forceOriginal: true } : {}),
    });
    const urgency = fastPathMatched ? 'high' : rendered.urgency;
    const dispatchId =
      rule.targetChannelAliases.length <= 1
        ? deterministicDispatchId(event.idempotencyKey, rule.targetChannelAlias)
        : deterministicDispatchId(event.idempotencyKey, `${rule.id}:${aliasKey}`);
    const request = pushDispatchRequestSchema.parse({
      dispatchId,
      eventId: event.eventId,
      channelAlias: rule.targetChannelAlias,
      ...(rule.targetChannelAliases.length > 1
        ? { channelAliases: rule.targetChannelAliases }
        : {}),
      content: rendered.content,
      format: DEFAULT_PUSH.format,
      urgency,
      metadata: {
        sourceKey: event.sourceKey,
        sourceType: event.sourceType,
        ruleId: rule.id,
        aiStatus: aiResult.status,
        ...(rendered.otpCode ? { verificationCode: rendered.otpCode } : {}),
        ...(patch ? { aiCategory: patch.category, aiUrgency: patch.urgency } : {}),
        ...(action === 'fallback_original' ? { aiFallback: rule.aiFailureFallback } : {}),
        ...(fastPathMatched && fastPath
          ? {
              fastPathLayer: fastPath.layer,
              ...(fastPath.reason ? { fastPathReason: fastPath.reason } : {}),
            }
          : {}),
      },
    });

    try {
      const response = await deps.gateway.dispatch(request, dispatchId);
      outcomes.push({
        ruleId: rule.id,
        ruleName: rule.name,
        channelAlias: rule.targetChannelAlias,
        channelAliases: rule.targetChannelAliases,
        status:
          response.acceptedCount > 0
            ? 'dispatched'
            : response.deduplicatedCount > 0
              ? 'deduplicated'
              : 'failed',
        dispatchId,
        acceptedCount: response.acceptedCount,
        deduplicatedCount: response.deduplicatedCount,
        urgency,
        ...(response.acceptedCount === 0 && response.deduplicatedCount === 0
          ? { reason: 'Gateway queued no deliveries for this alias' }
          : {}),
      });
    } catch (err) {
      outcomes.push({
        ruleId: rule.id,
        ruleName: rule.name,
        channelAlias: rule.targetChannelAlias,
        channelAliases: rule.targetChannelAliases,
        status: 'failed',
        dispatchId,
        urgency,
        reason: describeError(err),
      });
      deps.logger.warn('dispatch', 'Gateway dispatch failed', {
        sourceKey: event.sourceKey,
        eventId: event.eventId,
        channelAlias: rule.targetChannelAlias,
        error: err,
      });
    }
  }

  const status = resolveAuditStatus(suppressed, suppressionReason, outcomes);

  insertEventAudit(deps.db, {
    id: auditId,
    eventId: event.eventId,
    sourceKey: event.sourceKey,
    sourceType: event.sourceType,
    origin: context.origin,
    status,
    aiStatus: aiResult.status,
    occurredAt: event.occurredAt,
    receivedAt: event.receivedAt,
    ingress: {
      origin: context.origin,
      sourceKey: context.sourceKey,
      ...(context.sourceId ? { sourceId: context.sourceId } : {}),
      ...(context.clientIp ? { clientIp: context.clientIp } : {}),
      contentType: context.contentType ?? null,
      ...(context.dedupKey ? { dedupKey: context.dedupKey } : {}),
      receivedAt: context.receivedAt,
      bodyBytes,
      headers: sanitizeAuditHeaders(context.headers),
      rawPayload: rawPayloadState,
      rawPayloadTruncated,
    },
    normalized: { event: auditSnapshot(event) },
    redaction: summarizeRedactionHits(
      aiResult.externalRequestMade
        ? aiResult.reports
        : fastPathExternalRequest
          ? fastPathReports
          : undefined,
    ),
    ai: buildAiStage(
      {
        ...aiResult,
        ...(fastPathExternalRequest ? { externalRequestMade: true } : {}),
      },
      (aiFailed || aiFallbackTriggered) && !suppressed,
      fastPath,
    ),
    routing: {
      suppressed,
      ...(suppressionReason ? { suppressionReason } : {}),
      matchedRules: matchedRules.map(describeMatchedRule),
      routes: outcomes,
    },
    rawPayloadEnc,
    rawPayloadExpiresAt,
    createdAt: nowMs,
  });

  deps.logger.info('routing', 'Processed event through hub pipeline', {
    auditId,
    eventId: event.eventId,
    sourceKey: event.sourceKey,
    status,
    aiStatus: aiResult.status,
    routes: outcomes.length,
  });

  return {
    auditId,
    status,
    aiStatus: aiResult.status,
    matchedRuleCount: matchedRules.length,
    routeCount: outcomes.length,
  };
}
