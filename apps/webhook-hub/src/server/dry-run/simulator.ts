import { DEFAULT_PUSH } from '@mg/shared/defaults';
import { createHash } from 'node:crypto';
import { canonicalEventSchema, type CanonicalEvent, type RuntimeSecrets } from '@mg/shared';
import { z } from 'zod';
import type { AiPipelinePolicy, AiPipelineStatus } from '../ai/pipeline';
import { DEFAULT_DRY_RUN_AI_MODE, DRY_RUN_RAW_BODY_MAX_CHARS } from '../../defaults';
import { getAiMasterSwitch, getAiPolicy, resolveQualifiedAiProviders } from '../ai/providers';
import { ruleUsesAi } from '../ai/readiness';
import { ignoreTerms, type AiPolicy } from '../../ai-policy';
import { triageModule } from '../ai/triage';
import { includeVerificationDetails } from '../ai/restore';
import {
  aiPatchSchema,
  classifyAiError,
  type AiPatch,
  type AiProviderConfig,
  type AiTokenUsage,
} from '../ai/types';
import { sanitizeAuditHeaders } from '../audit/privacy';
import { findEventAudit, readAuditRawPayload } from '../audit/store';
import type { EventAuditRecord } from '../audit/types';
import { adaptInboundEvent, AdapterError, type NormalizedEvent } from '../adapters';
import { describeError } from '../errors';
import type { WebhookHubDbHandle } from '../db';
import type { FetchLike } from '../ai/types';
import { createAiProviderFetch } from '../outbound-proxy';
import { buildAiSafeEvent, type AiSafeEvent } from '../redaction/ai-safe-event';
import { PlaceholderVault, type RestoreDetailedResult } from '../redaction/placeholder-vault';
import { RegexDetector } from '../redaction/regex-detector';
import type { RedactionDetector } from '../redaction/types';
import { listEnabledRedactionRules } from '../redaction/rules';
import {
  describeMatchedRule,
  deterministicDispatchId,
  matchesStaticConditions,
  renderRulePush,
  matchesIgnoreTerms,
  resolveRuleDeliveryAction,
  selectRoutes,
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

interface AiSimulation {
  status: AiPipelineStatus;
  policy: AiPipelinePolicy;
  providerId?: string;
  latencyMs: number;
  externalRequestMade: boolean;
  tokenUsage?: AiTokenUsage;
  rawOutput?: AiPatch;
  output?: AiPatch;
  error?: string;
}

interface RestorationPreview {
  title: RestoreDetailedResult;
  summary: RestoreDetailedResult;
  reason: RestoreDetailedResult;
  keyPoints: RestoreDetailedResult[];
  actions: RestoreDetailedResult[];
  tags: RestoreDetailedResult[];
  corrupted: string[];
}

type AiSimulationOutcome = AiSimulation & { restoration?: RestorationPreview };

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

function restorePatch(vault: PlaceholderVault, rawPatch: AiPatch): RestorationPreview {
  const title = vault.restoreDetailed(rawPatch.title);
  const summary = vault.restoreDetailed(rawPatch.summary);
  const reason = vault.restoreDetailed(rawPatch.reason);
  const keyPoints = rawPatch.keyPoints.map((point) => vault.restoreDetailed(point));
  const actions = rawPatch.actions.map((action) => vault.restoreDetailed(action));
  const tags = rawPatch.tags.map((tag) => vault.restoreDetailed(tag));
  const corrupted = [
    ...title.corrupted,
    ...summary.corrupted,
    ...reason.corrupted,
    ...keyPoints.flatMap((point) => point.corrupted),
    ...actions.flatMap((action) => action.corrupted),
    ...tags.flatMap((tag) => tag.corrupted),
  ];
  return { title, summary, reason, keyPoints, actions, tags, corrupted };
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

  // Eligibility is resolved exactly once: the plan both gates model inference and drives the AI
  // stage, so a provider error surfaces instead of being re-resolved (or swallowed) later.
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
  const literalMatch = matchesIgnoreTerms(event, terms);
  const aiPlan = planAiSimulation(deps, literalMatch || skipDraft ? 'skip' : input.aiMode);
  const simulation = await runAiSimulation(deps, event, aiPlan, promptPolicy, input.mockPatch);
  const { ai, built } = simulation;

  const aiSucceeded = ai.status === 'ok';
  const { suppressed, suppressionReason, matchedRules } = selectRoutes(
    candidates,
    event,
    aiSucceeded ? 'ok' : ai.status === 'skipped' ? 'skipped' : 'failed',
    ai.output ?? ai.rawOutput,
    { ...matchOptions, literalMatch, hasIgnoreTerms: terms.length > 0 },
  );

  const renderContext = {
    locale: getPushLocale(deps.db),
    ...(source ? { sourceName: source.name } : {}),
  };
  // A lone `direct` rule never triggers a model call, so its preview must not use simulated AI
  // output either: the operator sees the same fallback body production would send.
  const renderPatch = draftRule && !ruleUsesAi(draftRule) ? undefined : ai.output;
  const previews: PushPreview[] = [];
  const dispatchedAliasKeys = new Set<string>();
  for (const rule of matchedRules) {
    const base = describeMatchedRule(rule);
    const aliasKey = [...rule.targetChannelAliases].sort().join(',');
    const dispatchId =
      rule.targetChannelAliases.length <= 1
        ? deterministicDispatchId(event.idempotencyKey, rule.targetChannelAlias)
        : deterministicDispatchId(event.idempotencyKey, `${rule.id}:${aliasKey}`);
    const action = resolveRuleDeliveryAction(rule, aiSucceeded);
    if (action === 'drop' || action === 'pause') {
      previews.push({
        ...base,
        wouldDispatch: false,
        dispatchId,
        reason: action === 'drop' ? 'ai_failure_fallback_drop' : 'ai_unavailable_paused',
      });
      continue;
    }
    if (dispatchedAliasKeys.has(aliasKey)) continue;
    dispatchedAliasKeys.add(aliasKey);
    const rendered = renderRulePush(rule, event, renderPatch, {
      ...renderContext,
      ...(action === 'fallback_original' ? { forceOriginal: true } : {}),
    });
    previews.push({
      ...base,
      wouldDispatch: true,
      dispatchId,
      content: rendered.content,
      urgency: rendered.urgency,
      fallbackApplied: rendered.fallbackApplied || action === 'fallback_original',
    });
  }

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
        aiSafePayload: built?.aiSafeEvent ?? null,
        reports: built?.reports ?? [],
        totalHits: built?.reports.reduce((total, report) => total + report.spans.length, 0) ?? 0,
      },
      ai: {
        status: ai.status,
        policy: ai.policy,
        providerId: ai.providerId ?? null,
        latencyMs: ai.latencyMs,
        externalRequestMade: ai.externalRequestMade,
        tokenUsage: ai.tokenUsage ?? null,
        rawOutput: ai.rawOutput ?? null,
        output: ai.output ?? null,
        error: ai.error ?? null,
      },
      routing: {
        suppressed,
        suppressionReason: suppressionReason ?? null,
        matchedRules: matchedRules.map(describeMatchedRule),
        previews,
      },
    },
    restoration: {
      summary: ai.restoration?.summary ?? null,
      reason: ai.restoration?.reason ?? null,
      tags: ai.restoration?.tags ?? [],
    },
  };
}

/**
 * Resolved Dry-Run AI plan. Master-switch and provider resolution happen once, before redaction,
 * and the typed outcome is carried into the simulation: provider errors stay visible and are
 * never silently downgraded to "regex only" by a second lookup.
 */
type AiSimulationPlan =
  | { kind: 'skip' }
  | { kind: 'mock' }
  | { kind: 'master_off' }
  | { kind: 'provider_unreadable'; error: string }
  | { kind: 'no_provider' }
  | { kind: 'live'; provider: AiProviderConfig };

function planAiSimulation(deps: DryRunDeps, mode: DryRunRequest['aiMode']): AiSimulationPlan {
  if (mode === 'skip') return { kind: 'skip' };
  if (mode === 'mock') return { kind: 'mock' };
  if (!getAiMasterSwitch(deps.db)) return { kind: 'master_off' };
  try {
    const provider = resolveQualifiedAiProviders(deps.db, deps.secrets.encryptKey)[0];
    return provider ? { kind: 'live', provider } : { kind: 'no_provider' };
  } catch (err) {
    return {
      kind: 'provider_unreadable',
      error: `AI provider configuration is unreadable: ${describeError(err)}`,
    };
  }
}

/** The model only runs when the AI stage will actually consume an AI-bound payload. */
interface SimulateAiInput {
  event: CanonicalEvent;
  promptPolicy: AiPolicy;
  plan: Extract<AiSimulationPlan, { kind: 'mock' | 'live' }>;
  aiSafeEvent: AiSafeEvent;
  reports: Awaited<ReturnType<typeof buildAiSafeEvent>>['reports'];
  vault: PlaceholderVault;
  mockPatch: DryRunRequest['mockPatch'];
}

async function runAiSimulation(
  deps: DryRunDeps,
  event: CanonicalEvent,
  plan: AiSimulationPlan,
  promptPolicy: AiPolicy,
  mockPatch: DryRunRequest['mockPatch'],
): Promise<{ ai: AiSimulationOutcome; built?: Awaited<ReturnType<typeof buildAiSafeEvent>> }> {
  if (plan.kind === 'mock' || plan.kind === 'live') {
    const vault = new PlaceholderVault();
    try {
      const built = await buildAiSafeEvent(
        event,
        deps.detector ?? new RegexDetector(listEnabledRedactionRules(deps.db)),
        vault,
      );
      const ai = await simulateAi(deps, { event, plan, promptPolicy, ...built, vault, mockPatch });
      return { ai, built };
    } finally {
      vault.destroy();
    }
  }
  return { ai: skippedSimulation(plan) };
}
function skippedSimulation(
  plan: Exclude<AiSimulationPlan, { kind: 'mock' | 'live' }>,
): AiSimulationOutcome {
  if (plan.kind === 'skip') {
    return {
      status: 'skipped',
      policy: 'skip_fast_path',
      latencyMs: 0,
      externalRequestMade: false,
    };
  }

  if (plan.kind === 'master_off') {
    return {
      status: 'skipped',
      policy: 'inherit',
      latencyMs: 0,
      externalRequestMade: false,
      error: 'AI master switch is off',
    };
  }

  if (plan.kind === 'provider_unreadable') {
    return {
      status: 'provider_error',
      policy: 'inherit',
      latencyMs: 0,
      externalRequestMade: false,
      error: plan.error,
    };
  }

  return {
    status: 'no_provider',
    policy: 'inherit',
    latencyMs: 0,
    externalRequestMade: false,
  };
}
async function simulateAi(deps: DryRunDeps, input: SimulateAiInput): Promise<AiSimulationOutcome> {
  const { plan } = input;
  if (plan.kind === 'mock') {
    const rawPatch = aiPatchSchema.parse({
      shouldNotify: true,
      urgency: DEFAULT_PUSH.urgency,
      summary:
        input.aiSafeEvent.title || input.aiSafeEvent.content.slice(0, 200) || 'Dry-run mock event',
      reason: 'Dry-run mock',
      tags: [],
      ...input.mockPatch,
    });
    const restored = restorePatch(
      input.vault,
      includeVerificationDetails(rawPatch, input.reports, input.event),
    );
    return finalizeSimulation(rawPatch, restored, {
      status: 'ok',
      policy: 'inherit',
      latencyMs: 0,
      externalRequestMade: false,
    });
  }

  // `live` is the only remaining plan kind: its provider was already resolved exactly once.
  const provider = plan.provider;
  const startedAt = deps.now();
  let tokenUsage: AiTokenUsage | undefined;
  try {
    const providerFetch = createAiProviderFetch({
      fetchImpl: deps.fetchImpl,
      proxyMode: provider.proxyMode,
      proxyUrl: provider.proxyUrl,
      ...(deps.resolveGlobalProxyUrl ? { resolveGlobalProxyUrl: deps.resolveGlobalProxyUrl } : {}),
    });
    const rawPatch = await triageModule.run(input.aiSafeEvent, {
      provider,
      policy: input.promptPolicy,
      fetchImpl: providerFetch,
      now: deps.now,
      onUsage: (usage) => {
        tokenUsage = usage;
      },
    });
    const restoration = restorePatch(
      input.vault,
      includeVerificationDetails(rawPatch, input.reports, input.event),
    );
    return finalizeSimulation(rawPatch, restoration, {
      status: 'ok',
      policy: 'inherit',
      latencyMs: deps.now() - startedAt,
      externalRequestMade: true,
      providerId: provider.id,
      tokenUsage,
    });
  } catch (err) {
    return {
      status: classifyAiError(err),
      policy: 'inherit',
      latencyMs: deps.now() - startedAt,
      externalRequestMade: true,
      providerId: provider.id,
      error: describeError(err),
    };
  }
}

function finalizeSimulation(
  rawPatch: AiPatch,
  restoration: RestorationPreview,
  base: Omit<AiSimulation, 'rawOutput' | 'output'>,
): AiSimulationOutcome {
  if (restoration.corrupted.length > 0) {
    return {
      ...base,
      status: 'corrupted_placeholder',
      rawOutput: rawPatch,
      error: 'AI corrupted one or more placeholder tokens',
      restoration,
    };
  }
  return {
    ...base,
    rawOutput: rawPatch,
    output: {
      ...rawPatch,
      title: restoration.title.text,
      summary: restoration.summary.text,
      reason: restoration.reason.text,
      keyPoints: restoration.keyPoints.map((point) => point.text),
      actions: restoration.actions.map((action) => action.text),
      tags: restoration.tags.map((tag) => tag.text),
    },
    restoration,
  };
}
