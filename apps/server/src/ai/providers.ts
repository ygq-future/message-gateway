import { AI_DEFAULTS, AI_LIMITS } from '@mg/shared/contracts';
import { AI_POLICY_DEFAULTS, AI_POLICY_MAX_CHARS, type AiPolicy } from '@mg/shared/contracts';
import { randomUUID } from 'node:crypto';
import {
  decryptSecret,
  decryptStoredProxyUrl,
  encryptSecret,
  encryptStoredProxyUrl,
  resolveOptionalUpdatedSecret,
} from '@mg/shared';
import { asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { WebhookHubDbHandle } from '../db';
import {
  aiProviders,
  systemSettings,
  type AiProviderInsert,
  type AiProviderRow,
} from '../db/schema';
import { type AiProviderConfig, type AiTokenUsage } from './types';
import { SettingValidationError, readSetting, writeSetting } from '../settings';
import {
  preserveRedactedProxyUrl,
  proxyModeOf,
  proxyModeSchema,
  proxyUrlFieldSchema,
  redactProxyCredentials,
  resolveCreateProxy,
  resolveProxyPatch,
  type ProxyMode,
} from '@mg/shared/proxy';

export const AI_MASTER_SWITCH_SETTING_KEY = 'ai.master.enabled';
/** One JSON row holding the operator-editable prompt policy; absent means built-in defaults. */
export const AI_POLICY_SETTING_KEY = 'ai.policy';

export const BASE_URL_RE = /^https?:\/\/[^\s]+$/i;

const responseLanguageSchema = z.string().trim().min(1).max(AI_LIMITS.languageChars);
const timeoutMsSchema = z.number().int().min(AI_LIMITS.minTimeoutMs).max(AI_LIMITS.maxTimeoutMs);

export const createAiProviderSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    baseUrl: z.string().trim().max(2048).regex(BASE_URL_RE, 'Base URL must be an http(s) URL'),
    model: z.string().trim().min(1).max(200),
    apiKey: z.string().trim().min(1).max(4096),
    /** Omitted defaults to Simplified Chinese. */
    responseLanguage: responseLanguageSchema.optional(),
    timeoutMs: timeoutMsSchema.optional(),
    priority: z
      .number()
      .int()
      .min(AI_LIMITS.minPriority)
      .max(AI_LIMITS.maxPriority)
      .default(AI_DEFAULTS.priority),
    enabled: z.boolean().default(AI_DEFAULTS.enabled),
    proxyMode: proxyModeSchema.optional(),
    proxyUrl: proxyUrlFieldSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.proxyMode === 'custom' && !value.proxyUrl) {
      ctx.addIssue({
        code: 'custom',
        path: ['proxyUrl'],
        message: 'Proxy URL is required when a custom proxy is selected',
      });
    }
  });
export type CreateAiProviderInput = z.infer<typeof createAiProviderSchema>;

export const updateAiProviderSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  baseUrl: z
    .string()
    .trim()
    .max(2048)
    .regex(BASE_URL_RE, 'Base URL must be an http(s) URL')
    .optional(),
  model: z.string().trim().min(1).max(200).optional(),
  /** Blank or omitted keeps the stored key. */
  apiKey: z.string().trim().max(4096).optional(),
  responseLanguage: z.string().trim().min(1).max(AI_LIMITS.languageChars).optional(),
  timeoutMs: timeoutMsSchema.optional(),
  priority: z.number().int().min(AI_LIMITS.minPriority).max(AI_LIMITS.maxPriority).optional(),
  enabled: z.boolean().optional(),
  proxyMode: proxyModeSchema.optional(),
  proxyUrl: proxyUrlFieldSchema.optional(),
});
export type UpdateAiProviderInput = z.infer<typeof updateAiProviderSchema>;

export type AiProviderTestState = 'passed' | 'untested' | 'failed' | 'stale';

/** Lifetime counters shown per node; they survive audit retention by living on the node row. */
export interface AiProviderStats {
  analysisCount: number;
  successCount: number;
  failureCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** ISO time of the last counted attempt (or the migration backfill marker). */
  updatedAt: string | null;
}

export interface AiProviderAdminView {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  responseLanguage: string;
  timeoutMs: number;
  priority: number;
  enabled: boolean;
  proxyMode: ProxyMode;
  proxyUrl: string | null;
  hasApiKey: boolean;
  configVersion: number;
  testState: AiProviderTestState;
  qualified: boolean;
  lastTestStatus: string | null;
  lastTestAt: string | null;
  lastTestError: string | null;
  lastTestConfigVersion: number | null;
  lastTestLatencyMs: number | null;
  createdAt: string;
  updatedAt: string;
  stats: AiProviderStats;
}

function providerAad(id: string): string {
  return `webhook-hub:ai-provider:${id}`;
}

export function providerProxyAad(id: string): string {
  return `webhook-hub:ai-provider-proxy:${id}`;
}

function redactStoredProxy(
  stored: string | null | undefined,
  encryptKey?: string,
  aad?: string,
): string | null {
  if (!stored) return null;
  const decrypted = aad ? decryptStoredProxyUrl(stored, encryptKey, aad) : stored;
  return decrypted ? redactProxyCredentials(decrypted) : null;
}

export function deriveProviderTestState(row: {
  configVersion: number;
  lastTestStatus: string | null;
  lastTestConfigVersion: number | null;
}): AiProviderTestState {
  if (!row.lastTestStatus) return 'untested';
  if (row.lastTestConfigVersion !== row.configVersion) return 'stale';
  return row.lastTestStatus === 'ok' ? 'passed' : 'failed';
}

function rowToAdminView(row: AiProviderRow, encryptKey?: string): AiProviderAdminView {
  const testState = deriveProviderTestState(row);
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.baseUrl,
    model: row.model,
    responseLanguage: row.responseLanguage,
    timeoutMs: row.timeoutMs,
    priority: row.priority,
    enabled: row.enabled,
    proxyMode: proxyModeOf(row),
    proxyUrl:
      row.proxyMode === 'custom'
        ? redactStoredProxy(row.proxyUrl, encryptKey, providerProxyAad(row.id))
        : null,
    hasApiKey: row.apiKeyEnc.length > 0,
    configVersion: row.configVersion,
    testState,
    qualified: row.enabled && testState === 'passed',
    lastTestStatus: row.lastTestStatus ?? null,
    lastTestAt: row.lastTestAt ?? null,
    lastTestError: row.lastTestError ?? null,
    lastTestConfigVersion: row.lastTestConfigVersion ?? null,
    lastTestLatencyMs: row.lastTestLatencyMs ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    stats: {
      analysisCount: row.analysisCount,
      successCount: row.successCount,
      failureCount: row.failureCount,
      promptTokens: row.promptTokens,
      completionTokens: row.completionTokens,
      totalTokens: row.totalTokens,
      updatedAt: row.statsUpdatedAt,
    },
  };
}

function rowToProviderConfig(row: AiProviderRow, encryptKey: string): AiProviderConfig {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.baseUrl,
    apiKey: decryptSecret(row.apiKeyEnc, encryptKey, providerAad(row.id)),
    model: row.model,
    responseLanguage: row.responseLanguage,
    timeoutMs: row.timeoutMs,
    priority: row.priority,
    enabled: row.enabled,
    proxyMode: proxyModeOf(row),
    proxyUrl: decryptStoredProxyUrl(row.proxyUrl, encryptKey, providerProxyAad(row.id)),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function getAiMasterSwitch(handle: WebhookHubDbHandle): boolean {
  const row = handle.db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.key, AI_MASTER_SWITCH_SETTING_KEY))
    .get();
  if (!row) return AI_DEFAULTS.masterEnabled;
  try {
    return JSON.parse(row.valueJson) === true;
  } catch {
    return false;
  }
}

export function setAiMasterSwitch(
  handle: WebhookHubDbHandle,
  enabled: boolean,
  nowMs = Date.now(),
): void {
  writeSetting(handle, AI_MASTER_SWITCH_SETTING_KEY, enabled, nowMs);
}

/** Operator-editable prompt sections; `extra` is optional additional guidance. */
const policySectionSchema = z.string().trim().min(1).max(AI_POLICY_MAX_CHARS);
const policyExtraSchema = z.string().trim().max(AI_POLICY_MAX_CHARS);

const POLICY_KEYS = Object.keys(AI_POLICY_DEFAULTS) as (keyof AiPolicy)[];

export const updateAiPolicySchema = z
  .object({
    urgency: policySectionSchema.optional(),
    notification: policySectionSchema.optional(),
    classification: policySectionSchema.optional(),
    summary: policySectionSchema.optional(),
    ignoreWords: policyExtraSchema.optional(),
    extra: policyExtraSchema.optional(),
  })
  .refine((value) => POLICY_KEYS.some((key) => value[key] !== undefined), {
    error: 'Provide at least one AI policy section',
  });
export type UpdateAiPolicyInput = z.infer<typeof updateAiPolicySchema>;

/**
 * Reads stored overrides field by field through the same schema the API validates, so a blank or
 * malformed value falls back to the built-in default instead of reaching the prompt.
 */
function readAiPolicy(value: unknown): AiPolicy {
  const policy: AiPolicy = { ...AI_POLICY_DEFAULTS };
  if (!value || typeof value !== 'object') return policy;
  const record = value as Record<string, unknown>;
  for (const key of POLICY_KEYS) {
    const parsed = (
      AI_POLICY_DEFAULTS[key] === '' ? policyExtraSchema : policySectionSchema
    ).safeParse(record[key]);
    if (parsed.success) policy[key] = parsed.data;
  }
  return policy;
}

/** Effective prompt policy; never throws, so one bad row cannot break message processing. */
export function getAiPolicy(handle: WebhookHubDbHandle): AiPolicy {
  return readAiPolicy(readSetting(handle, AI_POLICY_SETTING_KEY));
}

/**
 * Merges the provided sections over the effective policy and persists only the values that differ
 * from the built-in defaults, so untouched sections follow future default improvements and a
 * restored default leaves no stale copy behind.
 */
export function setAiPolicy(
  handle: WebhookHubDbHandle,
  patch: UpdateAiPolicyInput,
  nowMs = Date.now(),
): AiPolicy {
  const current = getAiPolicy(handle);
  const next: AiPolicy = { ...current, ...patch };
  const overrides: Partial<AiPolicy> = {};
  for (const key of POLICY_KEYS) {
    if (next[key] !== AI_POLICY_DEFAULTS[key]) overrides[key] = next[key];
  }
  writeSetting(handle, AI_POLICY_SETTING_KEY, overrides, nowMs);
  return next;
}

export function listAiProviders(
  handle: WebhookHubDbHandle,
  encryptKey?: string,
): AiProviderAdminView[] {
  return handle.db
    .select()
    .from(aiProviders)
    .orderBy(asc(aiProviders.priority), asc(aiProviders.createdAt))
    .all()
    .map((row) => rowToAdminView(row, encryptKey));
}

export function findAiProviderById(
  handle: WebhookHubDbHandle,
  id: string,
  encryptKey?: string,
): AiProviderAdminView | undefined {
  const row = handle.db.select().from(aiProviders).where(eq(aiProviders.id, id)).get();
  return row ? rowToAdminView(row, encryptKey) : undefined;
}

export function loadAiProviderConfig(
  handle: WebhookHubDbHandle,
  id: string,
  encryptKey: string,
): AiProviderConfig | undefined {
  const row = handle.db.select().from(aiProviders).where(eq(aiProviders.id, id)).get();
  return row ? rowToProviderConfig(row, encryptKey) : undefined;
}

/**
 * Resolves all enabled, persisted-test-passed AI providers matching their current config version,
 * ordered by priority. Never falls back to untested or failed nodes.
 */
export function resolveQualifiedAiProviders(
  handle: WebhookHubDbHandle,
  encryptKey: string,
): AiProviderConfig[] {
  const rows = handle.db
    .select()
    .from(aiProviders)
    .where(eq(aiProviders.enabled, true))
    .orderBy(asc(aiProviders.priority), asc(aiProviders.createdAt))
    .all();
  return rows
    .filter((row) => deriveProviderTestState(row) === 'passed')
    .map((row) => rowToProviderConfig(row, encryptKey));
}

export function createAiProvider(
  handle: WebhookHubDbHandle,
  input: CreateAiProviderInput,
  encryptKey: string,
  nowMs = Date.now(),
): AiProviderAdminView {
  const proxy = resolveCreateProxy(input.proxyMode, input.proxyUrl);
  if (!proxy.ok) throw new SettingValidationError(proxy.error);
  const id = randomUUID();
  const nowIso = new Date(nowMs).toISOString();
  const values: AiProviderInsert = {
    id,
    name: input.name,
    baseUrl: input.baseUrl,
    apiKeyEnc: encryptSecret(input.apiKey, encryptKey, providerAad(id)),
    model: input.model,
    responseLanguage: input.responseLanguage ?? AI_DEFAULTS.responseLanguage,
    timeoutMs: input.timeoutMs ?? AI_DEFAULTS.timeoutMs,
    priority: input.priority,
    enabled: input.enabled,
    proxyMode: proxy.proxyMode,
    proxyUrl: encryptStoredProxyUrl(proxy.proxyUrl, encryptKey, providerProxyAad(id)),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  handle.db.insert(aiProviders).values(values).run();
  const created = findAiProviderById(handle, id, encryptKey);
  if (!created) throw new Error('Created AI provider could not be reloaded');
  return created;
}

export function updateAiProvider(
  handle: WebhookHubDbHandle,
  id: string,
  patch: UpdateAiProviderInput,
  encryptKey: string,
  nowMs = Date.now(),
): AiProviderAdminView | undefined {
  const existing = handle.db.select().from(aiProviders).where(eq(aiProviders.id, id)).get();
  if (!existing) return undefined;

  const existingProxyPlain = decryptStoredProxyUrl(
    existing.proxyUrl,
    encryptKey,
    providerProxyAad(id),
  );
  const proxy = resolveProxyPatch(
    { proxyMode: existing.proxyMode, proxyUrl: existingProxyPlain },
    {
      ...patch,
      ...(patch.proxyUrl !== undefined
        ? { proxyUrl: preserveRedactedProxyUrl(patch.proxyUrl, existingProxyPlain) }
        : {}),
    },
  );
  if (!proxy.ok) throw new SettingValidationError(proxy.error);
  const trimmedKey = patch.apiKey?.trim();
  const nextBaseUrl = patch.baseUrl ?? existing.baseUrl;
  const nextModel = patch.model ?? existing.model;
  const nextTimeoutMs = patch.timeoutMs ?? existing.timeoutMs;
  let apiKeyChanged = false;
  if (trimmedKey && trimmedKey.length > 0) {
    try {
      const currentKey = decryptSecret(existing.apiKeyEnc, encryptKey, providerAad(id));
      apiKeyChanged = trimmedKey !== currentKey;
    } catch {
      apiKeyChanged = true;
    }
  }
  const nextName = patch.name ?? existing.name;
  const nextResponseLanguage = patch.responseLanguage ?? existing.responseLanguage;
  const nextPriority = patch.priority ?? existing.priority;
  const nextEnabled = patch.enabled ?? existing.enabled;
  const proxyChanged =
    proxy.proxyMode !== existing.proxyMode || proxy.proxyUrl !== existingProxyPlain;
  const connectionChanged =
    nextBaseUrl !== existing.baseUrl ||
    nextModel !== existing.model ||
    nextTimeoutMs !== existing.timeoutMs ||
    proxyChanged ||
    apiKeyChanged;

  if (
    !connectionChanged &&
    nextName === existing.name &&
    nextResponseLanguage === existing.responseLanguage &&
    nextPriority === existing.priority &&
    nextEnabled === existing.enabled
  ) {
    return findAiProviderById(handle, id, encryptKey);
  }

  const apiKeyEnc = apiKeyChanged
    ? (resolveOptionalUpdatedSecret(
        patch.apiKey,
        existing.apiKeyEnc,
        encryptKey,
        providerAad(id),
      ) ?? existing.apiKeyEnc)
    : existing.apiKeyEnc;
  const proxyUrlStored = proxyChanged
    ? encryptStoredProxyUrl(proxy.proxyUrl, encryptKey, providerProxyAad(id))
    : existing.proxyUrl;

  handle.db
    .update(aiProviders)
    .set({
      name: nextName,
      baseUrl: nextBaseUrl,
      apiKeyEnc,
      model: nextModel,
      responseLanguage: nextResponseLanguage,
      timeoutMs: nextTimeoutMs,
      priority: nextPriority,
      enabled: nextEnabled,
      proxyMode: proxy.proxyMode,
      proxyUrl: proxyUrlStored,
      configVersion: connectionChanged ? existing.configVersion + 1 : existing.configVersion,
      updatedAt: new Date(nowMs).toISOString(),
    })
    .where(eq(aiProviders.id, id))
    .run();
  return findAiProviderById(handle, id, encryptKey);
}

export interface StartedAiProbe {
  probeSeq: number;
  configVersion: number;
}

/** Claims a monotonic probe slot for the node's current config version before sending the probe. */
export function beginAiProviderProbe(
  handle: WebhookHubDbHandle,
  id: string,
): StartedAiProbe | undefined {
  return handle.client.transaction(() => {
    const row = handle.db
      .select({
        id: aiProviders.id,
        probeSeq: aiProviders.probeSeq,
        configVersion: aiProviders.configVersion,
      })
      .from(aiProviders)
      .where(eq(aiProviders.id, id))
      .get();
    if (!row) return undefined;
    const probeSeq = row.probeSeq + 1;
    handle.db.update(aiProviders).set({ probeSeq }).where(eq(aiProviders.id, id)).run();
    return { probeSeq, configVersion: row.configVersion };
  })();
}

/**
 * Persists a probe result only if it belongs to the latest probe sequence and current config
 * version. Stale/out-of-order responses never qualify or overwrite a newer configuration.
 */
export function recordAiProviderProbeResult(
  handle: WebhookHubDbHandle,
  id: string,
  input: {
    probeSeq: number;
    configVersion: number;
    status: string;
    error?: string;
    latencyMs: number;
    testedAtMs: number;
  },
): { applied: boolean } {
  const result = handle.db
    .update(aiProviders)
    .set({
      lastTestStatus: input.status,
      lastTestAt: new Date(input.testedAtMs).toISOString(),
      lastTestError: input.status === 'ok' ? null : (input.error ?? input.status),
      lastTestConfigVersion: input.configVersion,
      lastTestLatencyMs: Math.max(0, Math.round(input.latencyMs)),
    })
    .where(
      sql`${aiProviders.id} = ${id} AND ${aiProviders.probeSeq} = ${input.probeSeq} AND ${aiProviders.configVersion} = ${input.configVersion}`,
    )
    .returning({ id: aiProviders.id })
    .all();
  return { applied: result.length > 0 };
}

export function deleteAiProvider(handle: WebhookHubDbHandle, id: string): boolean {
  const removed = handle.db
    .delete(aiProviders)
    .where(eq(aiProviders.id, id))
    .returning({ id: aiProviders.id })
    .all();
  return removed.length > 0;
}

/** Normalized, always-present token counters for one analysis call. */
export interface AiTokenCounts {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/**
 * Provider usage is optional and providers disagree about `total_tokens`. Missing totals are
 * derived from the prompt/completion split; missing parts count as zero and are never estimated.
 */
export function normalizeTokenUsage(usage: AiTokenUsage | undefined): AiTokenCounts {
  const promptTokens = usage?.promptTokens ?? 0;
  const completionTokens = usage?.completionTokens ?? 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens: usage?.totalTokens ?? promptTokens + completionTokens,
  };
}

/**
 * Adds one analysis call to the node's lifetime counters. These columns live on the node row, so
 * the totals survive audit retention. A storage failure never aborts a message.
 */
export function recordAiNodeUsage(
  handle: WebhookHubDbHandle,
  input: {
    providerId: string;
    /** Only a request that really left the host counts; local failures never inflate a node. */
    externalRequestMade: boolean;
    success: boolean;
    tokenUsage?: AiTokenUsage;
    nowMs: number;
  },
): void {
  if (!input.externalRequestMade) return;
  const tokens = normalizeTokenUsage(input.tokenUsage);
  const success = input.success ? 1 : 0;
  handle.db
    .update(aiProviders)
    .set({
      analysisCount: sql`${aiProviders.analysisCount} + 1`,
      successCount: sql`${aiProviders.successCount} + ${success}`,
      failureCount: sql`${aiProviders.failureCount} + ${1 - success}`,
      promptTokens: sql`${aiProviders.promptTokens} + ${tokens.promptTokens}`,
      completionTokens: sql`${aiProviders.completionTokens} + ${tokens.completionTokens}`,
      totalTokens: sql`${aiProviders.totalTokens} + ${tokens.totalTokens}`,
      statsUpdatedAt: new Date(input.nowMs).toISOString(),
    })
    .where(eq(aiProviders.id, input.providerId))
    .run();
}
