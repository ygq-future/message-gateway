import { DEFAULT_PUSH } from '@mg/shared/defaults';
import { createHash } from 'node:crypto';
import { canonicalEventSchema, type CanonicalEvent, type RuntimeSecrets } from '@mg/shared';
import { z } from 'zod';
import { runAiPipeline, type AiPipelineResult } from '../ai/pipeline';
import { DEFAULT_DRY_RUN_AI_MODE, DRY_RUN_RAW_BODY_MAX_CHARS } from '@mg/shared/contracts';
import { getAiPolicy } from '../ai/providers';
import { ruleUsesAi } from '../ai/readiness';
import { ignoreTerms, type AiPolicy } from '@mg/shared/contracts';
import { AI_REDACTION_WINDOW } from '../ai/triage';
import {
  includeVerificationDetails,
  restoreAiPatchDetailed,
  type RestoredAiPatchDetailed,
} from '../ai/restore';
import { aiPatchSchema, type AiPatch, type FetchLike } from '../ai/types';
import { sanitizeAuditHeaders } from '../audit/privacy';
import { findEventAudit, readAuditRawPayload } from '../audit/store';
import type { EventAuditRecord } from '../audit/types';
import { adaptInboundEvent, AdapterError, type NormalizedEvent } from '../adapters';
import { describeError } from '../errors';
import type { WebhookHubDbHandle } from '../db';
import { evaluateRoutingAndDispatches } from '../processing/evaluate';
import { buildAiSafeEvent } from '../redaction/ai-safe-event';
import { PlaceholderVault } from '../redaction/placeholder-vault';
import { RedactionInputTooLargeError, RegexDetector } from '../redaction/regex-detector';
import type { RedactionDetector } from '../redaction/types';
import { listEnabledRedactionRules } from '../redaction/rules';
import {
  describeMatchedRule,
  matchesStaticConditions,
  type MatchedRuleSummary,
} from '../routing/engine';
import { getPushLocale } from '../routing/locale';
import { listEnabledRoutingRules } from '../routing/store';
import { routingRuleDraftSchema, type RoutingRule } from '../routing/types';
import { findSourceByKey } from '../sources/repository';

export const dryRunRequestSchema = z
  .object({
    sourceKey: z.string().trim().min(1).max(128).optional(),
    auditId: z.string().trim().min(1).max(128).optional(),
    rawBody: z.string().max(DRY_RUN_RAW_BODY_MAX_CHARS).optional(),
    body: z.unknown().optional(),
    headers: z.record(z.string().max(128), z.string().max(4096)).default({}),
    aiMode: z.enum(['live', 'mock', 'skip']).default(DEFAULT_DRY_RUN_AI_MODE),
    mockPatch: aiPatchSchema.partial().optional(),
    /** Unsaved drawer draft; when present it is the only rule evaluated by the preview. */
    draftRule: routingRuleDraftSchema.optional(),
  })
  .refine((value) => value.sourceKey !== undefined || value.auditId !== undefined, {
    error: 'Either sourceKey or auditId is required',
    path: ['sourceKey'],
  });
export type DryRunRequest = z.infer<typeof dryRunRequestSchema>;

export class DryRunError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'DryRunError';
    this.status = status;
  }
}

export interface DryRunDeps {
  db: WebhookHubDbHandle;
  secrets: RuntimeSecrets;
  now: () => number;
  fetchImpl: FetchLike;
  /** Global proxy resolver used by providers in `inherit` mode. */
  resolveGlobalProxyUrl?: () => string | null;
  /** Effective local detector (regex plus optional AstrLink Guard); defaults to regex-only. */
  detector?: RedactionDetector;
}

interface PushPreview extends MatchedRuleSummary {
  wouldDispatch: boolean;
  dispatchId: string;
  content?: string;
  urgency?: AiPatch['urgency'];
  reason?: string;
  /** True when a smart preset fell back to the original message because AI output was unusable. */
  fallbackApplied?: boolean;
}

function buildEventFromPayload(
  sourceKey: string,
  normalized: NormalizedEvent,
  nowMs: number,
  rawBody: Buffer,
): CanonicalEvent {
  const seed = createHash('sha256')
    .update(sourceKey)
    .update('\u0000')
    .update(rawBody)
    .digest('hex')
    .slice(0, 24);
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: `dry-run-${seed.slice(0, 12)}`,
    idempotencyKey: `dry-run:${sourceKey}:${seed}`,
    sourceType: normalized.sourceType,
    sourceKey,
    occurredAt: normalized.occurredAt,
    receivedAt: new Date(nowMs).toISOString(),
    sender: normalized.sender,
    title: normalized.title,
    content: normalized.content,
    tags: normalized.tags,
    metadata: normalized.metadata,
  });
}

/**
 * Pure in-memory 5-stage Dry-Run: normalizes a sample payload (or imports a stored audit), runs
 * local redaction, optionally exercises live/mock AI, evaluates routing and renders push previews.
 * It never writes `event_audits` rows and never calls the Chat Gateway.
 */
export async function runDryRun(deps: DryRunDeps, input: DryRunRequest) {
  const auditRecord: EventAuditRecord | undefined = input.auditId
    ? findEventAudit(deps.db, input.auditId)
    : undefined;
  if (input.auditId && !auditRecord) {
    throw new DryRunError('Audit record not found', 404);
  }

  const sourceKey = input.sourceKey ?? auditRecord?.sourceKey;
  if (!sourceKey) throw new DryRunError('sourceKey is required');
  const source = findSourceByKey(deps.db, sourceKey);
  const internalAudit = auditRecord?.origin === 'internal';
  if (!source && !internalAudit) {
    throw new DryRunError(`Source "${sourceKey}" not found`, 404);
  }
  const effectiveSourceKey = source?.key ?? sourceKey;
  const sourceName = source?.name ?? 'Mail Collector';

  const warnings: string[] = [];
  let rawBody: Buffer | undefined;
  if (input.rawBody !== undefined) {
    rawBody = Buffer.from(input.rawBody, 'utf8');
  } else if (input.body !== undefined) {
    rawBody = Buffer.from(JSON.stringify(input.body), 'utf8');
  } else if (auditRecord) {
    try {
      rawBody = readAuditRawPayload(deps.db, auditRecord.id, deps.secrets.encryptKey);
    } catch {
      warnings.push('Raw payload could not be decrypted; replaying the normalized snapshot.');
    }
    if (!rawBody && warnings.length === 0) {
      warnings.push('Raw payload was not retained; replaying the normalized snapshot.');
    }
  } else {
    throw new DryRunError('rawBody or body is required when no auditId is imported');
  }

  const nowMs = deps.now();
  let event: CanonicalEvent;
  if (rawBody) {
    if (source) {
      let normalized: NormalizedEvent;
      try {
        normalized = adaptInboundEvent({ source, rawBody, nowMs });
      } catch (err) {
        if (err instanceof AdapterError) throw new DryRunError(err.message, 400);
        throw err;
      }
      event = buildEventFromPayload(source.key, normalized, nowMs, rawBody);
    } else {
      let payload: unknown;
      try {
        payload = JSON.parse(rawBody.toString('utf8'));
      } catch {
        throw new DryRunError('Internal audit raw payload is not valid JSON', 400);
      }
      const parsed = canonicalEventSchema.safeParse(payload);
      if (!parsed.success) {
        throw new DryRunError('Internal audit raw payload is not a CanonicalEvent', 400);
      }
      event = parsed.data;
    }
  } else if (auditRecord) {
    event = canonicalEventSchema.parse({
      schemaVersion: 1,
      ...auditRecord.normalized.event,
    });
  } else {
    throw new DryRunError('Unable to derive a normalized event for the Dry-Run');
  }

  const headers = {
    ...(auditRecord?.ingress.headers ?? {}),
    ...input.headers,
  };
  const bodyBytes = rawBody?.byteLength ?? 0;
  const ingress = {
    origin: auditRecord?.origin ?? 'hook',
    sourceKey: effectiveSourceKey,
    sourceName,
    contentType: auditRecord?.ingress.contentType ?? 'application/json',
    receivedAt: event.receivedAt,
    bodyBytes,
    rawPayload: rawBody ? 'provided' : 'missing',
    headers: sanitizeAuditHeaders(headers),
  };

  const matchOptions = { internal: internalAudit };
  const draftRule: RoutingRule | undefined = input.draftRule
    ? {
        ...input.draftRule,
        id: input.draftRule.id ?? 'draft-rule',
        version: 1,
        createdAt: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
      }
    : undefined;
  const candidates = (draftRule ? [draftRule] : listEnabledRoutingRules(deps.db)).filter(
    (rule) => rule.enabled && matchesStaticConditions(event, rule.conditions, matchOptions),
  );
  const skipDraft = draftRule && (!ruleUsesAi(draftRule) || candidates.length === 0);
  const promptPolicy = getAiPolicy(deps.db);
  const terms = candidates.length ? ignoreTerms(promptPolicy.ignoreWords) : [];
  const effectiveMode = skipDraft ? 'skip' : input.aiMode;
  const aiResult = await executeDryRunAi(deps, event, effectiveMode, promptPolicy, input.mockPatch);

  const renderContext = {
    locale: getPushLocale(deps.db),
    ...(source ? { sourceName: source.name } : {}),
  };
  // A lone `direct` rule never triggers a model call, so its preview must not use simulated AI
  // output either: the operator sees the same fallback body production would send.
  const renderPatch =
    draftRule && !ruleUsesAi(draftRule)
      ? undefined
      : aiResult.status === 'ok'
        ? aiResult.patch
        : undefined;
  const evaluation = evaluateRoutingAndDispatches({
    candidates,
    event,
    aiStatus: aiResult.status,
    routingPatch: aiResult.patch ?? aiResult.rawPatch,
    renderPatch,
    matchOptions,
    hasIgnoreTerms: terms.length > 0,
    renderContext,
  });

  const previews: PushPreview[] = evaluation.dispatches.map((item) => {
    const base = describeMatchedRule(item.rule);
    if (item.kind === 'skip') {
      return {
        ...base,
        wouldDispatch: false,
        dispatchId: item.dispatchId,
        reason: item.reason,
      };
    }
    return {
      ...base,
      wouldDispatch: true,
      dispatchId: item.dispatchId,
      content: item.rendered.content,
      urgency: item.urgency,
      fallbackApplied: item.fallbackApplied,
    };
  });

  const reports = aiResult.reports ?? [];
  return {
    ok: true,
    sourceKey: effectiveSourceKey,
    sourceName,
    aiMode: input.aiMode,
    importedFromAuditId: auditRecord?.id ?? null,
    warnings,
    stages: {
      ingress,
      normalized: {
        event,
      },
      redaction: {
        aiSafePayload: aiResult.aiSafeEvent ?? null,
        reports,
        totalHits: reports.reduce((total, report) => total + report.spans.length, 0),
      },
      ai: {
        status: aiResult.status,
        policy: aiResult.policy,
        providerId: aiResult.providerId ?? null,
        latencyMs: aiResult.latencyMs,
        externalRequestMade: aiResult.externalRequestMade,
        tokenUsage: aiResult.tokenUsage ?? null,
        rawOutput: aiResult.rawPatch ?? null,
        output: aiResult.patch ?? null,
        error: aiResult.error ?? null,
      },
      routing: {
        suppressed: evaluation.suppressed,
        suppressionReason: evaluation.suppressionReason ?? null,
        matchedRules: evaluation.matchedRules.map(describeMatchedRule),
        previews,
      },
    },
    restoration: {
      summary: aiResult.restoration?.summary ?? null,
      reason: aiResult.restoration?.reason ?? null,
      tags: aiResult.restoration?.tags ?? [],
    },
  };
}

async function executeDryRunAi(
  deps: DryRunDeps,
  event: CanonicalEvent,
  mode: DryRunRequest['aiMode'],
  promptPolicy: AiPolicy,
  mockPatch: DryRunRequest['mockPatch'],
): Promise<AiPipelineResult & { restoration?: RestoredAiPatchDetailed }> {
  if (mode === 'skip') {
    return {
      status: 'skipped',
      policy: 'skip_fast_path',
      aiEnabled: false,
      externalRequestMade: false,
      latencyMs: 0,
    };
  }

  if (mode === 'live') {
    return runAiPipeline(deps.db, {
      event,
      encryptKey: deps.secrets.encryptKey,
      policy: 'inherit',
      promptPolicy,
      fetchImpl: deps.fetchImpl,
      ...(deps.resolveGlobalProxyUrl ? { resolveGlobalProxyUrl: deps.resolveGlobalProxyUrl } : {}),
      now: deps.now,
      ...(deps.detector ? { detector: deps.detector } : {}),
      recordSideEffects: false,
      detailedRestoration: true,
    });
  }

  const vault = new PlaceholderVault();
  try {
    const built = await buildAiSafeEvent(
      event,
      deps.detector ?? new RegexDetector(listEnabledRedactionRules(deps.db)),
      vault,
      AI_REDACTION_WINDOW,
    );
    const rawPatch = aiPatchSchema.parse({
      shouldNotify: true,
      urgency: DEFAULT_PUSH.urgency,
      summary:
        built.aiSafeEvent.title || built.aiSafeEvent.content.slice(0, 200) || 'Dry-run mock event',
      reason: 'Dry-run mock',
      tags: [],
      ...mockPatch,
    });
    const restored = restoreAiPatchDetailed(
      vault,
      includeVerificationDetails(rawPatch, built.reports, event),
    );
    if (restored.corrupted.length > 0) {
      return {
        status: 'corrupted_placeholder',
        policy: 'inherit',
        aiEnabled: true,
        externalRequestMade: false,
        latencyMs: 0,
        aiSafeEvent: built.aiSafeEvent,
        reports: built.reports,
        rawPatch,
        restoration: restored.detailed,
        error: `AI corrupted ${restored.corrupted.length} placeholder token(s)`,
      };
    }
    return {
      status: 'ok',
      policy: 'inherit',
      aiEnabled: true,
      externalRequestMade: false,
      latencyMs: 0,
      aiSafeEvent: built.aiSafeEvent,
      reports: built.reports,
      rawPatch,
      patch: restored.patch,
      restoration: restored.detailed,
    };
  } catch (err) {
    const errorText =
      err instanceof RedactionInputTooLargeError
        ? err.message
        : `Local redaction failed: ${describeError(err)}`;
    return {
      status: 'redaction_error',
      policy: 'inherit',
      aiEnabled: true,
      externalRequestMade: false,
      latencyMs: 0,
      error: errorText,
    };
  } finally {
    vault.destroy();
  }
}
