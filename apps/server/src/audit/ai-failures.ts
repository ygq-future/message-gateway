import { randomUUID } from 'node:crypto';
import { decryptSecret, encryptSecret } from '@mg/shared';
import { and, count, desc, eq, gte, lte, or, sql, type SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { AI_REQUEST_FAILURES } from '../ai/types';
import type { WebhookHubDbHandle } from '../db';
import { aiFailures, type AiFailureRow } from '../db/ai-failures-schema';
import {
  AI_FAILURE_RETENTION_OPTIONS,
  DEFAULT_AI_FAILURE_RETENTION_DAYS,
} from '@mg/shared/contracts';
import { readSetting, SettingValidationError, writeSetting } from '../settings';

export const AI_FAILURE_RETENTION_SETTING_KEY = 'ai.failureRetentionDays';

const DAY_MS = 24 * 60 * 60 * 1000;

/** `analysis` is a pipeline call, `probe` an operator-initiated connectivity test. */
export const AI_FAILURE_KINDS = ['analysis', 'probe'] as const;
export type AiFailureKind = (typeof AI_FAILURE_KINDS)[number];

/**
 * Closed failure vocabulary shared by the pipeline, the probe and the UI. A successful exchange is
 * never stored, so `ok` is deliberately absent.
 */
export const AI_FAILURE_STATUSES = [...AI_REQUEST_FAILURES, 'corrupted_placeholder'] as const;
export type AiFailureStatus = (typeof AI_FAILURE_STATUSES)[number];

/** Public projection: metadata only, never the sealed prompt or provider body. */
export interface AiFailureListItem {
  id: string;
  providerId: string | null;
  providerName: string;
  model: string;
  kind: AiFailureKind;
  status: AiFailureStatus;
  eventId: string | null;
  sourceKey: string | null;
  httpStatus: number | null;
  latencyMs: number;
  error: string;
  /** True when a provider body was captured and sealed; derived without reading the blob. */
  hasResponse: boolean;
  createdAt: number;
  expiresAt: number;
}

/** Decrypted diagnostic payload; operator-only material behind the authenticated admin API. */
export interface AiFailureDetail extends AiFailureListItem {
  /** Complete system prompt exactly as it was sent, including every policy clause. */
  systemPrompt: string;
  /** Placeholder-safe user message exactly as it was sent. */
  userMessage: string;
  /** Raw provider body (non-2xx included); null when no reply was received. */
  rawResponse: string | null;
}

export interface AiFailureFilter {
  /** Free-text search across provider name, model, event id, source key and error text. */
  query?: string;
  providerId?: string;
  kind?: AiFailureKind;
  status?: AiFailureStatus;
  eventId?: string;
  /** Epoch milliseconds lower bound (inclusive). */
  from?: number;
  /** Epoch milliseconds upper bound (inclusive). */
  to?: number;
  limit: number;
  offset: number;
}

export interface RecordAiFailureInput {
  kind: AiFailureKind;
  status: AiFailureStatus;
  provider: { id: string; name: string; model: string };
  eventId?: string;
  sourceKey?: string;
  /** Provider reply status; omitted when the request never produced a response. */
  httpStatus?: number;
  latencyMs: number;
  /** Provider-safe explanation; the raw body stays sealed in `responseEnc`. */
  error: string;
  systemPrompt: string;
  userMessage: string;
  rawResponse?: string;
  /** The node's API key; any echo of it is removed before the copy is sealed. */
  providerApiKey?: string;
  encryptKey: string;
  nowMs: number;
}

const REDACTED_CREDENTIAL = '[REDACTED]';

/**
 * Removes an echoed credential from a diagnostic copy. A provider that quotes the request back
 * must not make us the second party that stores its key; everything else stays byte-for-byte.
 */
function stripCredential(text: string, secret: string | undefined): string {
  return secret ? text.replaceAll(secret, REDACTED_CREDENTIAL) : text;
}

export function getAiFailureRetentionDays(handle: WebhookHubDbHandle): number {
  const value = readSetting(handle, AI_FAILURE_RETENTION_SETTING_KEY);
  if (
    typeof value === 'number' &&
    (AI_FAILURE_RETENTION_OPTIONS as readonly number[]).includes(value)
  ) {
    return value;
  }
  return DEFAULT_AI_FAILURE_RETENTION_DAYS;
}

/** Retention 0 means "keep nothing": stored failures are purged with the new setting. */
export function setAiFailureRetentionDays(
  handle: WebhookHubDbHandle,
  days: number,
  nowMs = Date.now(),
): number {
  if (!(AI_FAILURE_RETENTION_OPTIONS as readonly number[]).includes(days)) {
    throw new SettingValidationError(
      `AI failure retention must be one of ${AI_FAILURE_RETENTION_OPTIONS.join(', ')} days`,
    );
  }
  handle.db.transaction((tx) => {
    const previousDays = getAiFailureRetentionDays(handle);
    writeSetting(handle, AI_FAILURE_RETENTION_SETTING_KEY, days, nowMs);
    if (days === 0) {
      tx.delete(aiFailures).run();
    } else if (days < previousDays) {
      // Shorter retention applies immediately. A later increase never extends an existing expiry.
      const cutoff = sql`${aiFailures.createdAt} + ${days * DAY_MS}`;
      tx.update(aiFailures)
        .set({ expiresAt: cutoff })
        .where(sql`${aiFailures.expiresAt} > ${cutoff}`)
        .run();
      tx.delete(aiFailures).where(lte(aiFailures.expiresAt, nowMs)).run();
    }
  });
  return days;
}

function failureAad(id: string): string {
  return `webhook-hub:ai-failure:${id}`;
}

/**
 * Seals one failed exchange. Only the failure path calls this; a successful analysis writes
 * nothing. The prompt copy is the exact pair that crossed the AI boundary, and the response copy is
 * the raw provider body, both encrypted with the hub master key and bound to the row id.
 */
export function recordAiFailure(
  handle: WebhookHubDbHandle,
  input: RecordAiFailureInput,
): string | undefined {
  const retentionDays = getAiFailureRetentionDays(handle);
  if (retentionDays <= 0) return undefined;

  const id = randomUUID();
  const promptEnc = encryptSecret(
    JSON.stringify({
      system: stripCredential(input.systemPrompt, input.providerApiKey),
      user: stripCredential(input.userMessage, input.providerApiKey),
    }),
    input.encryptKey,
    failureAad(id),
  );
  const responseEnc =
    input.rawResponse === undefined
      ? null
      : encryptSecret(
          stripCredential(input.rawResponse, input.providerApiKey),
          input.encryptKey,
          failureAad(id),
        );

  handle.db
    .insert(aiFailures)
    .values({
      id,
      providerId: input.provider.id,
      providerName: input.provider.name,
      model: input.provider.model,
      kind: input.kind,
      status: input.status,
      eventId: input.eventId ?? null,
      sourceKey: input.sourceKey ?? null,
      httpStatus: input.httpStatus ?? null,
      latencyMs: Math.max(0, Math.round(input.latencyMs)),
      error: stripCredential(input.error, input.providerApiKey).slice(0, 2000),
      promptEnc,
      responseEnc,
      createdAt: input.nowMs,
      expiresAt: input.nowMs + retentionDays * DAY_MS,
    })
    .run();
  return id;
}

/** Columns a list query reads: metadata plus a derived body flag, never a sealed blob. */
type AiFailureListRow = Omit<AiFailureRow, 'promptEnc' | 'responseEnc'> & { hasResponse: number };

function rowToListItem(row: AiFailureListRow): AiFailureListItem {
  return {
    id: row.id,
    providerId: row.providerId,
    providerName: row.providerName,
    model: row.model,
    kind: row.kind as AiFailureKind,
    status: row.status as AiFailureStatus,
    eventId: row.eventId,
    sourceKey: row.sourceKey,
    httpStatus: row.httpStatus,
    latencyMs: row.latencyMs,
    error: row.error,
    hasResponse: row.hasResponse !== 0,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
  };
}

function buildFilter(filter: AiFailureFilter): SQL | undefined {
  const conditions: SQL[] = [];
  if (filter.providerId) conditions.push(eq(aiFailures.providerId, filter.providerId));
  if (filter.kind) conditions.push(eq(aiFailures.kind, filter.kind));
  if (filter.status) conditions.push(eq(aiFailures.status, filter.status));
  if (filter.eventId) conditions.push(eq(aiFailures.eventId, filter.eventId));
  if (filter.from !== undefined) conditions.push(gte(aiFailures.createdAt, filter.from));
  if (filter.to !== undefined) conditions.push(lte(aiFailures.createdAt, filter.to));
  const query = filter.query?.trim().toLowerCase();
  if (query) {
    // `instr` keeps operator input literal: `%` and `_` stay characters instead of wildcards.
    const contains = (column: SQLiteColumn) => sql`instr(lower(${column}), ${query}) > 0`;
    const searchable = or(
      contains(aiFailures.providerName),
      contains(aiFailures.model),
      contains(aiFailures.eventId),
      contains(aiFailures.sourceKey),
      contains(aiFailures.error),
    );
    if (searchable) conditions.push(searchable);
  }
  return conditions.length > 0 ? and(...conditions) : undefined;
}

export function listAiFailures(
  handle: WebhookHubDbHandle,
  filter: AiFailureFilter,
): { items: AiFailureListItem[]; total: number } {
  const where = buildFilter(filter);
  // The sealed prompt and response blobs are never part of a list query: the page only needs
  // metadata, and a boolean tells the UI whether a body exists at all.
  const items = handle.db
    .select({
      id: aiFailures.id,
      providerId: aiFailures.providerId,
      providerName: aiFailures.providerName,
      model: aiFailures.model,
      kind: aiFailures.kind,
      status: aiFailures.status,
      eventId: aiFailures.eventId,
      sourceKey: aiFailures.sourceKey,
      httpStatus: aiFailures.httpStatus,
      latencyMs: aiFailures.latencyMs,
      error: aiFailures.error,
      createdAt: aiFailures.createdAt,
      expiresAt: aiFailures.expiresAt,
      hasResponse: sql<number>`case when ${aiFailures.responseEnc} is null then 0 else 1 end`,
    })
    .from(aiFailures)
    .where(where)
    .orderBy(desc(aiFailures.createdAt), desc(aiFailures.id))
    .limit(filter.limit)
    .offset(filter.offset)
    .all()
    .map(rowToListItem);
  const totalRow = handle.db.select({ value: count() }).from(aiFailures).where(where).get();
  return { items, total: Number(totalRow?.value ?? 0) };
}

/**
 * Decrypts one stored failure for the operator. Nothing here re-introduces a secret: the prompt
 * copy only ever held placeholders and the response copy is the provider's own reply.
 */
export function readAiFailure(
  handle: WebhookHubDbHandle,
  id: string,
  encryptKey: string,
): AiFailureDetail | undefined {
  const row = handle.db.select().from(aiFailures).where(eq(aiFailures.id, id)).get();
  if (!row) return undefined;
  const prompt = JSON.parse(decryptSecret(row.promptEnc, encryptKey, failureAad(row.id))) as {
    system?: unknown;
    user?: unknown;
  };
  return {
    ...rowToListItem({ ...row, hasResponse: row.responseEnc === null ? 0 : 1 }),
    systemPrompt: typeof prompt.system === 'string' ? prompt.system : '',
    userMessage: typeof prompt.user === 'string' ? prompt.user : '',
    rawResponse:
      row.responseEnc === null
        ? null
        : decryptSecret(row.responseEnc, encryptKey, failureAad(row.id)),
  };
}

/** Removes one record; a stale id is a no-op so a reopened page cannot fail. */
export function deleteAiFailure(handle: WebhookHubDbHandle, id: string): number {
  const deleted = handle.db
    .delete(aiFailures)
    .where(eq(aiFailures.id, id))
    .returning({ id: aiFailures.id })
    .all();
  return deleted.length;
}

/** Operator-initiated wipe: removes every stored failure regardless of its retention window. */
export function clearAiFailures(handle: WebhookHubDbHandle): number {
  const deleted = handle.db.delete(aiFailures).returning({ id: aiFailures.id }).all();
  return deleted.length;
}

export function countAiFailures(handle: WebhookHubDbHandle): number {
  const row = handle.db.select({ value: count() }).from(aiFailures).get();
  return Number(row?.value ?? 0);
}

/** Purges every failure whose retention window closed. Idempotent and safe to run hourly. */
export function pruneAiFailures(handle: WebhookHubDbHandle, nowMs: number): number {
  const deleted = handle.db
    .delete(aiFailures)
    .where(lte(aiFailures.expiresAt, nowMs))
    .returning({ id: aiFailures.id })
    .all();
  return deleted.length;
}
