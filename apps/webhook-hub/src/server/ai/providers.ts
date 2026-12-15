import { AI_DEFAULTS, AI_LIMITS } from '../../ai-config';
import { randomUUID } from 'node:crypto';
import { decryptSecret, encryptSecret, resolveOptionalUpdatedSecret } from '@mg/shared';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { WebhookHubDbHandle } from '../db';
import {
  aiProviders,
  systemSettings,
  type AiProviderInsert,
  type AiProviderRow,
} from '../db/schema';
import { type AiProviderConfig } from './types';

export const AI_MASTER_SWITCH_SETTING_KEY = 'ai.master.enabled';

export const BASE_URL_RE = /^https?:\/\/[^\s]+$/i;

const responseLanguageSchema = z.string().trim().min(1).max(AI_LIMITS.languageChars);
const timeoutMsSchema = z.number().int().min(AI_LIMITS.minTimeoutMs).max(AI_LIMITS.maxTimeoutMs);

export const createAiProviderSchema = z.object({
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
});
export type UpdateAiProviderInput = z.infer<typeof updateAiProviderSchema>;

export interface AiProviderAdminView {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  responseLanguage: string;
  timeoutMs: number;
  priority: number;
  enabled: boolean;
  hasApiKey: boolean;
  createdAt: string;
  updatedAt: string;
}

function providerAad(id: string): string {
  return `webhook-hub:ai-provider:${id}`;
}

function rowToAdminView(row: AiProviderRow): AiProviderAdminView {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.baseUrl,
    model: row.model,
    responseLanguage: row.responseLanguage,
    timeoutMs: row.timeoutMs,
    priority: row.priority,
    enabled: row.enabled,
    hasApiKey: row.apiKeyEnc.length > 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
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
  const updatedAt = new Date(nowMs).toISOString();
  handle.db
    .insert(systemSettings)
    .values({
      key: AI_MASTER_SWITCH_SETTING_KEY,
      valueJson: JSON.stringify(enabled),
      updatedAt,
    })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: { valueJson: JSON.stringify(enabled), updatedAt },
    })
    .run();
}

export function listAiProviders(handle: WebhookHubDbHandle): AiProviderAdminView[] {
  return handle.db
    .select()
    .from(aiProviders)
    .orderBy(asc(aiProviders.priority), asc(aiProviders.createdAt))
    .all()
    .map(rowToAdminView);
}

export function findAiProviderById(
  handle: WebhookHubDbHandle,
  id: string,
): AiProviderAdminView | undefined {
  const row = handle.db.select().from(aiProviders).where(eq(aiProviders.id, id)).get();
  return row ? rowToAdminView(row) : undefined;
}

export function loadAiProviderConfig(
  handle: WebhookHubDbHandle,
  id: string,
  encryptKey: string,
): AiProviderConfig | undefined {
  const row = handle.db.select().from(aiProviders).where(eq(aiProviders.id, id)).get();
  return row ? rowToProviderConfig(row, encryptKey) : undefined;
}

/** Selects the highest-priority enabled provider for the modular AI pipeline. */
export function resolveActiveAiProvider(
  handle: WebhookHubDbHandle,
  encryptKey: string,
): AiProviderConfig | undefined {
  const row = handle.db
    .select()
    .from(aiProviders)
    .where(eq(aiProviders.enabled, true))
    .orderBy(asc(aiProviders.priority), asc(aiProviders.createdAt))
    .get();
  return row ? rowToProviderConfig(row, encryptKey) : undefined;
}

export function createAiProvider(
  handle: WebhookHubDbHandle,
  input: CreateAiProviderInput,
  encryptKey: string,
  nowMs = Date.now(),
): AiProviderAdminView {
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
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  handle.db.insert(aiProviders).values(values).run();
  const created = findAiProviderById(handle, id);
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

  const apiKeyEnc =
    resolveOptionalUpdatedSecret(patch.apiKey, existing.apiKeyEnc, encryptKey, providerAad(id)) ??
    existing.apiKeyEnc;

  handle.db
    .update(aiProviders)
    .set({
      name: patch.name ?? existing.name,
      baseUrl: patch.baseUrl ?? existing.baseUrl,
      apiKeyEnc,
      model: patch.model ?? existing.model,
      responseLanguage: patch.responseLanguage ?? existing.responseLanguage,
      timeoutMs: patch.timeoutMs ?? existing.timeoutMs,
      priority: patch.priority ?? existing.priority,
      enabled: patch.enabled ?? existing.enabled,
      updatedAt: new Date(nowMs).toISOString(),
    })
    .where(eq(aiProviders.id, id))
    .run();
  return findAiProviderById(handle, id);
}

export function deleteAiProvider(handle: WebhookHubDbHandle, id: string): boolean {
  const removed = handle.db
    .delete(aiProviders)
    .where(eq(aiProviders.id, id))
    .returning({ id: aiProviders.id })
    .all();
  return removed.length > 0;
}
