import { readResponseJsonWithLimit, type CanonicalEvent } from '@mg/shared';
import {
  SYSTEM_ONE_KINDS,
  type FastPathReason,
  type SystemOneDecisionSummary,
  type SystemOneProbeResult,
} from '@mg/shared/contracts';
import { z } from 'zod';
import { describeError } from '../errors';
import { createAiProviderFetch } from '../outbound-proxy';
import { buildAiSafeEvent, type PreparedAiRedaction } from '../redaction/ai-safe-event';
import { PlaceholderVault } from '../redaction/placeholder-vault';
import type { FieldRedactionReport, RedactionDetector } from '../redaction/types';
import type { SystemOneRuntimeConfig } from '../settings';
import { AI_REDACTION_WINDOW, truncateForAi } from './triage';
import { AiError, AiHttpError, AiParseError, AiTimeoutError, type FetchLike } from './types';

/**
 * Dual-gate System One evaluation schema (`POST /v1/systemone`).
 *
 * Calibrated against real Vault placeholders (`{{TYPE_<hex>}}`): combining the `noul` probability
 * gate with the `choice` kind prevents false positives like "Verify your email preferences" where
 * the label looks like `verify_link` while `is_instant_verify` stays low.
 */
export const SYSTEM_ONE_QUESTIONS = {
  is_instant_verify: {
    type: 'noul',
    instructions:
      'Note: sensitive values in this JSON payload may be replaced with placeholders formatted as {{TYPE_<hex>}} (e.g. {{OTP_...}}, {{URL_...}}, {{EMAIL_...}}, {{NAME_...}}, {{PHONE_...}}, {{DATE_...}}, {{BANK_CARD_...}}). Is this message an immediate, time-sensitive verification or authentication action needed right now (a one-time login/2FA/payment code, email/account verification link, magic sign-in link, or password reset link)? Answer NO for promo/coupon/invite/order/confirmation codes, package pickup codes, CI/exit codes, newsletters, preference updates, or marketing emails.',
  },
  is_urgent_security: {
    type: 'noul',
    instructions:
      'Is this an urgent real-time account security alert (such as unauthorized/new device login, password changed, or 2FA disabled)? Answer NO for routine digests, dependency alerts, or marketing.',
  },
  kind: {
    type: 'choice',
    instructions:
      'Classify the primary purpose of this notification. Sensitive values may appear as {{TYPE_<hex>}} placeholders.',
    criteria: {
      otp_code:
        'One-time code (numeric, alphanumeric, or {{OTP_...}} placeholder) needed immediately to log in, register, authorize payment, or pass 2FA',
      verify_link:
        'Immediate action link (or {{URL_...}} placeholder) to verify email/account, sign in (magic link), or reset password',
      security_alert: 'Real-time account security alert (new device login, password/2FA change)',
      delivery_pickup: 'Package pickup code or delivery arrival notice',
      marketing_or_spam:
        'Promotions, coupons, discount codes, invite codes, newsletters, SMS ads, or spam',
      order_or_invoice: 'Order confirmation, shipping update, receipt, invoice, or booking number',
      dev_or_system: 'CI/build alerts, dependency advisories, code review, or system status',
      other: 'Any other notification',
    },
  },
} as const;

const systemOneResponseSchema = z.object({
  model: z.string().min(1),
  answers: z.object({
    is_instant_verify: z.object({
      type: z.literal('noul'),
      noul: z.number().min(0).max(1),
    }),
    is_urgent_security: z.object({
      type: z.literal('noul'),
      noul: z.number().min(0).max(1),
    }),
    kind: z.object({
      type: z.literal('choice'),
      choice: z.enum(SYSTEM_ONE_KINDS),
      confidence: z.number().min(0).max(1),
    }),
  }),
  usage: z
    .object({
      input_tokens: z.number().int().nonnegative().optional(),
      output_tokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

export function buildSystemOneUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  if (normalized.endsWith('/systemone')) return normalized;
  return `${normalized}/systemone`;
}

export interface SystemOneRequestOptions {
  baseUrl: string;
  model: string;
  apiKey?: string | null;
  state: string;
  timeoutMs: number;
  fetchImpl?: FetchLike;
}

/**
 * Minimal System One protocol client (`POST /v1/systemone`). Compatible with TypeSafe Jev and
 * self-hosted endpoints (such as Laya). Never embeds upstream response bodies or API keys in errors.
 */
export async function requestSystemOneDecision(
  options: SystemOneRequestOptions,
): Promise<SystemOneDecisionSummary> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs);

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
  };
  if (options.apiKey && options.apiKey.trim().length > 0) {
    headers.authorization = `Bearer ${options.apiKey.trim()}`;
  }

  try {
    const response = await fetchImpl(buildSystemOneUrl(options.baseUrl), {
      method: 'POST',
      redirect: 'manual',
      headers,
      body: JSON.stringify({
        model: options.model,
        state: options.state,
        questions: SYSTEM_ONE_QUESTIONS,
      }),
      signal: controller.signal,
    });

    if (!response.ok) throw new AiHttpError(response.status);

    let payload: unknown;
    try {
      payload = await readResponseJsonWithLimit(response);
    } catch (err) {
      if (timedOut) throw new AiTimeoutError(options.timeoutMs);
      throw new AiParseError('System One endpoint returned a non-JSON HTTP body', { cause: err });
    }

    const parsed = systemOneResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new AiParseError('System One response did not match the expected answers schema');
    }

    const { answers, usage } = parsed.data;
    return {
      model: parsed.data.model,
      instantVerifyProbability: answers.is_instant_verify.noul,
      urgentSecurityProbability: answers.is_urgent_security.noul,
      kind: answers.kind.choice,
      kindConfidence: answers.kind.confidence,
      ...(usage?.input_tokens !== undefined ? { inputTokens: usage.input_tokens } : {}),
      ...(usage?.output_tokens !== undefined ? { outputTokens: usage.output_tokens } : {}),
    };
  } catch (err) {
    if (err instanceof AiError) throw err;
    if (timedOut) throw new AiTimeoutError(options.timeoutMs);
    throw new AiError('System One request failed before a response was received', { cause: err });
  } finally {
    clearTimeout(timer);
  }
}

export type SystemOneGateThresholds = Pick<
  SystemOneRuntimeConfig,
  'instantVerifyThreshold' | 'securityAlertThreshold' | 'routeSecurityAlerts'
>;

export interface SystemOneGateVerdict {
  matched: boolean;
  reason?: Extract<FastPathReason, 'systemone_instant_verify' | 'systemone_security_alert'>;
}

/** Dual-gate decision rule combining calibrated `noul` probability and `choice` kind. */
export function evaluateSystemOneGate(
  decision: SystemOneDecisionSummary,
  thresholds: SystemOneGateThresholds,
): SystemOneGateVerdict {
  if (
    decision.instantVerifyProbability >= thresholds.instantVerifyThreshold &&
    (decision.kind === 'otp_code' || decision.kind === 'verify_link')
  ) {
    return { matched: true, reason: 'systemone_instant_verify' };
  }
  if (
    thresholds.routeSecurityAlerts &&
    decision.urgentSecurityProbability >= thresholds.securityAlertThreshold &&
    decision.kind === 'security_alert'
  ) {
    return { matched: true, reason: 'systemone_security_alert' };
  }
  return { matched: false };
}

export interface SystemOneClassificationResult {
  matched: boolean;
  reason?: Extract<FastPathReason, 'systemone_instant_verify' | 'systemone_security_alert'>;
  externalRequestMade: boolean;
  latencyMs: number;
  redactionMs?: number;
  apiLatencyMs?: number;
  decision?: SystemOneDecisionSummary;
  reports?: FieldRedactionReport[];
  /** Returned only when `retainRedaction: true` so the caller can reuse the same Vault in Layer 2. */
  preparedRedaction?: PreparedAiRedaction;
  error?: string;
}

export interface ClassifyWithSystemOneOptions {
  detector: RedactionDetector;
  fetchImpl?: FetchLike;
  resolveGlobalProxyUrl?: () => string | null;
  now?: () => number;
  /** When true, caller owns `preparedRedaction.vault.destroy()` so Layer 2 reuses the single redaction pass. */
  retainRedaction?: boolean;
}

/**
 * Classifies an event through the System One protocol using the exact same local redaction
 * boundary (`buildAiSafeEvent` + `PlaceholderVault`) as the Chat AI pipeline.
 * Uses overlapped head/tail windows so cross-boundary secrets stay intact while emitting one
 * unified report indexed against the original event content.
 * Never throws: any failure returns `{ matched: false, error }` so routing falls through to Chat AI.
 */
export async function classifyEventWithSystemOne(
  event: CanonicalEvent,
  config: SystemOneRuntimeConfig,
  options: ClassifyWithSystemOneOptions,
): Promise<SystemOneClassificationResult> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const vault = new PlaceholderVault();
  let retained = false;
  let externalRequestMade = false;
  let redactionMs: number | undefined;
  let apiLatencyMs: number | undefined;
  let preparedRedaction: PreparedAiRedaction | undefined;
  try {
    const redactStartedAt = now();
    const built = await buildAiSafeEvent(event, options.detector, vault, AI_REDACTION_WINDOW);
    redactionMs = now() - redactStartedAt;
    if (options.retainRedaction) {
      preparedRedaction = { ...built, vault, redactionMs };
      retained = true;
    }
    const { aiSafeEvent } = built;
    const combined = [aiSafeEvent.title, aiSafeEvent.content]
      .filter((part) => part.length > 0)
      .join('\n\n');
    // `sourceKey` is operator metadata and never leaves the host.
    const state = JSON.stringify({
      sourceType: aiSafeEvent.sourceType,
      occurredAt: aiSafeEvent.occurredAt,
      sender: aiSafeEvent.sender,
      text: truncateForAi(combined),
    });

    const providerFetch = createAiProviderFetch({
      fetchImpl: options.fetchImpl ?? fetch,
      proxyMode: config.proxyMode,
      proxyUrl: config.proxyUrl,
      ...(options.resolveGlobalProxyUrl
        ? { resolveGlobalProxyUrl: options.resolveGlobalProxyUrl }
        : {}),
    });

    externalRequestMade = true;
    const apiStartedAt = now();
    const decision = await requestSystemOneDecision({
      baseUrl: config.baseUrl,
      model: config.model,
      apiKey: config.apiKey,
      state,
      timeoutMs: config.timeoutMs,
      fetchImpl: providerFetch,
    });
    apiLatencyMs = now() - apiStartedAt;
    const verdict = evaluateSystemOneGate(decision, config);
    return {
      matched: verdict.matched,
      ...(verdict.reason ? { reason: verdict.reason } : {}),
      externalRequestMade,
      latencyMs: now() - startedAt,
      redactionMs,
      apiLatencyMs,
      decision,
      reports: built.reports,
      ...(preparedRedaction ? { preparedRedaction } : {}),
    };
  } catch (err) {
    return {
      matched: false,
      externalRequestMade,
      latencyMs: now() - startedAt,
      ...(redactionMs !== undefined ? { redactionMs } : {}),
      ...(apiLatencyMs !== undefined ? { apiLatencyMs } : {}),
      ...(preparedRedaction ? { reports: preparedRedaction.reports, preparedRedaction } : {}),
      error: describeError(err),
    };
  } finally {
    if (!retained) vault.destroy();
  }
}

const PROBE_STATE = JSON.stringify({
  sourceType: 'email',
  occurredAt: '2026-01-01T00:00:00.000Z',
  sender: { name: 'System One Probe' },
  text: 'Your verification code is {{OTP_0123456789ab}}. Expires in 5 minutes.',
});

export async function probeSystemOneEndpoint(
  options: Omit<SystemOneRequestOptions, 'state'> & { now?: () => number },
): Promise<SystemOneProbeResult> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  try {
    const decision = await requestSystemOneDecision({
      baseUrl: options.baseUrl,
      model: options.model,
      apiKey: options.apiKey,
      state: PROBE_STATE,
      timeoutMs: options.timeoutMs,
      fetchImpl: options.fetchImpl,
    });
    return {
      available: true,
      latencyMs: now() - startedAt,
      model: decision.model,
      instantVerifyProbability: decision.instantVerifyProbability,
      kind: decision.kind,
    };
  } catch (err) {
    return {
      available: false,
      latencyMs: now() - startedAt,
      error: describeError(err),
    };
  }
}
