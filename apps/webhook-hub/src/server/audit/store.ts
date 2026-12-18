import { randomUUID } from 'node:crypto';
import { decryptSecret, type CanonicalEvent, type MailDedupMatch } from '@mg/shared';
import { and, asc, count, desc, eq, gte, inArray, lt, lte, sql, type SQL } from 'drizzle-orm';
import { AUDIT_PREVIEW_LIMITS } from '../../defaults';
import type { WebhookHubDbHandle } from '../db';
import { eventAudits, type EventAuditRow } from '../db/schema';
import {
  type AuditAiStage,
  type AuditDedupMailbox,
  type AuditDedupReference,
  type AuditEventSnapshot,
  type AuditIngressStage,
  type AuditNormalizedStage,
  type AuditRedactionStage,
  type AuditRoutingStage,
  type AuditStatus,
  type EventAuditListItem,
  type EventAuditRecord,
} from './types';
import type { AiPipelineStatus } from '../ai/pipeline';

export interface AuditWriteInput {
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
  rawPayloadEnc: string | null;
  rawPayloadExpiresAt: number | null;
  createdAt: number;
}

export interface AuditListFilter {
  sourceKey?: string;
  status?: AuditStatus;
  aiStatus?: AiPipelineStatus;
  eventId?: string;
  /** Epoch milliseconds lower bound (inclusive). */
  from?: number;
  /** Epoch milliseconds upper bound (inclusive). */
  to?: number;
  limit: number;
  offset: number;
}

function parseJsonColumn<T>(raw: string, column: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new Error(`Invalid JSON in event_audits.${column}`, { cause: err });
  }
}

/**
 * Collapses control characters and whitespace, then truncates untrusted display text so audit
 * list metadata stays single-line and bounded regardless of the original payload.
 */
export function sanitizeAuditPreviewText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  let cleaned = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    cleaned += code < 0x20 || code === 0x7f ? ' ' : char;
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim();
  const chars = Array.from(normalized);
  if (chars.length <= maxChars) return normalized;
  return `${chars
    .slice(0, maxChars - 1)
    .join('')
    .trimEnd()}…`;
}

function nullablePreviewText(value: unknown, maxChars: number): string | null {
  const text = sanitizeAuditPreviewText(value, maxChars);
  return text.length > 0 ? text : null;
}

export interface AuditListPreview {
  subject: string;
  senderName: string | null;
  senderAddress: string | null;
  recipientName: string | null;
  recipientAddress: string | null;
  sourceMailbox: string | null;
  sourceMailboxAddress: string | null;
  sourceFolder: string | null;
  sourceAccountId: string | null;
}

function previewFromRaw(raw: {
  subject: string | null;
  senderName: string | null;
  senderAddress: string | null;
  recipientName: string | null;
  recipientAddress: string | null;
  sourceMailbox: string | null;
  sourceMailboxAddress: string | null;
  sourceFolder: string | null;
  sourceAccountId: string | null;
}): AuditListPreview {
  return {
    subject: sanitizeAuditPreviewText(raw.subject, AUDIT_PREVIEW_LIMITS.subjectChars),
    senderName: nullablePreviewText(raw.senderName, AUDIT_PREVIEW_LIMITS.senderNameChars),
    senderAddress: nullablePreviewText(raw.senderAddress, AUDIT_PREVIEW_LIMITS.senderAddressChars),
    recipientName: nullablePreviewText(raw.recipientName, AUDIT_PREVIEW_LIMITS.recipientNameChars),
    recipientAddress: nullablePreviewText(
      raw.recipientAddress,
      AUDIT_PREVIEW_LIMITS.recipientAddressChars,
    ),
    sourceMailbox: nullablePreviewText(raw.sourceMailbox, AUDIT_PREVIEW_LIMITS.sourceMailboxChars),
    sourceMailboxAddress: nullablePreviewText(
      raw.sourceMailboxAddress,
      AUDIT_PREVIEW_LIMITS.sourceMailboxAddressChars,
    ),
    sourceFolder: nullablePreviewText(raw.sourceFolder, AUDIT_PREVIEW_LIMITS.sourceFolderChars),
    sourceAccountId: nullablePreviewText(
      raw.sourceAccountId,
      AUDIT_PREVIEW_LIMITS.sourceMailboxChars,
    ),
  };
}

function metadataString(metadata: Record<string, unknown> | undefined, key: string): string | null {
  const value = metadata?.[key];
  return typeof value === 'string' ? value : null;
}

export function auditPreviewFromEvent(
  event: Partial<AuditEventSnapshot> | undefined,
): AuditListPreview {
  const metadata = event?.metadata;
  return previewFromRaw({
    subject: event?.title ?? null,
    senderName: event?.sender?.name ?? null,
    senderAddress: event?.sender?.address ?? null,
    recipientName: metadataString(metadata, 'recipientName'),
    recipientAddress: metadataString(metadata, 'recipientAddress'),
    sourceMailbox: metadataString(metadata, 'accountName'),
    sourceMailboxAddress: metadataString(metadata, 'accountAddress'),
    sourceFolder: metadataString(metadata, 'folder'),
    sourceAccountId: metadataString(metadata, 'accountId'),
  });
}

function rowToListItem(row: EventAuditRow): Omit<EventAuditListItem, keyof AuditListPreview> {
  return {
    id: row.id,
    eventId: row.eventId,
    sourceKey: row.sourceKey,
    sourceType: row.sourceType,
    origin: row.origin === 'internal' ? 'internal' : 'hook',
    status: row.status as AuditStatus,
    aiStatus: row.aiStatus as AiPipelineStatus,
    occurredAt: row.occurredAt,
    receivedAt: row.receivedAt,
    createdAt: row.createdAt,
    hasRawPayload: row.rawPayloadEnc !== null,
  };
}

function rowToRecord(row: EventAuditRow): EventAuditRecord & AuditListPreview {
  const normalized = parseJsonColumn<AuditNormalizedStage>(
    row.stageNormalizedJson,
    'stage_normalized_json',
  );
  return {
    ...rowToListItem(row),
    ...auditPreviewFromEvent(normalized.event),
    ingress: parseJsonColumn<AuditIngressStage>(row.stageIngressJson, 'stage_ingress_json'),
    normalized,
    redaction: parseJsonColumn<AuditRedactionStage>(row.stageRedactionJson, 'stage_redaction_json'),
    ai: parseJsonColumn<AuditAiStage>(row.stageAiJson, 'stage_ai_json'),
    routing: parseJsonColumn<AuditRoutingStage>(row.stageRoutingJson, 'stage_routing_json'),
    rawPayloadExpiresAt: row.rawPayloadExpiresAt,
  };
}

export function auditRawPayloadAad(auditId: string): string {
  return `webhook-hub:audit:${auditId}`;
}

export function insertEventAudit(handle: WebhookHubDbHandle, input: AuditWriteInput): void {
  handle.db
    .insert(eventAudits)
    .values({
      id: input.id,
      eventId: input.eventId,
      sourceKey: input.sourceKey,
      sourceType: input.sourceType,
      origin: input.origin,
      status: input.status,
      aiStatus: input.aiStatus,
      occurredAt: input.occurredAt,
      receivedAt: input.receivedAt,
      stageIngressJson: JSON.stringify(input.ingress),
      stageNormalizedJson: JSON.stringify(input.normalized),
      stageRedactionJson: JSON.stringify(input.redaction),
      stageAiJson: JSON.stringify(input.ai),
      stageRoutingJson: JSON.stringify(input.routing),
      rawPayloadEnc: input.rawPayloadEnc,
      rawPayloadExpiresAt: input.rawPayloadExpiresAt,
      createdAt: input.createdAt,
    })
    .run();
}

const DUPLICATE_ENVELOPE_METADATA_KEYS = [
  'accountId',
  'accountName',
  'accountAddress',
  'folder',
  'recipientName',
  'recipientAddress',
] as const;

/**
 * Persists a privacy-safe audit for an internal mail event that was skipped because its body
 * matched an earlier event. The snapshot keeps envelope display fields (subject, sender,
 * recipient, mailbox and folder) but never the body, tags or body hashes; AI/routing are
 * explicitly marked as skipped.
 */
export function recordMailDuplicate(
  handle: WebhookHubDbHandle,
  event: CanonicalEvent,
  match: MailDedupMatch,
  nowMs: number,
): void {
  // A replay of the same duplicate must not add another row; existing audits stay immutable.
  const existing = handle.db
    .select({ routingJson: eventAudits.stageRoutingJson })
    .from(eventAudits)
    .where(and(eq(eventAudits.eventId, event.eventId), eq(eventAudits.status, 'deduplicated')))
    .all();
  for (const row of existing) {
    const routing = parseJsonColumn<AuditRoutingStage>(row.routingJson, 'stage_routing_json');
    if (routing.dedup && sameMailDedupMatch(routing.dedup, match)) return;
  }

  const routing: AuditRoutingStage = {
    suppressed: false,
    matchedRules: [],
    routes: [],
    dedup: match,
  };

  const metadata: Record<string, unknown> = {};
  for (const key of DUPLICATE_ENVELOPE_METADATA_KEYS) {
    const value = event.metadata[key];
    if (typeof value === 'string' && value.length > 0) metadata[key] = value;
  }
  const sender: AuditEventSnapshot['sender'] = {};
  if (event.sender.name) sender.name = event.sender.name;
  if (event.sender.address) sender.address = event.sender.address;
  if (event.sender.platformId) sender.platformId = event.sender.platformId;

  insertEventAudit(handle, {
    id: randomUUID(),
    eventId: event.eventId,
    sourceKey: event.sourceKey,
    sourceType: event.sourceType,
    origin: 'internal',
    status: 'deduplicated',
    aiStatus: 'skipped',
    occurredAt: event.occurredAt,
    receivedAt: event.receivedAt,
    ingress: {
      origin: 'internal',
      sourceKey: event.sourceKey,
      receivedAt: event.receivedAt,
      contentType: null,
      bodyBytes: 0,
      headers: {},
      rawPayload: 'disabled',
      rawPayloadTruncated: false,
    },
    normalized: {
      event: {
        eventId: event.eventId,
        idempotencyKey: event.idempotencyKey,
        sourceType: event.sourceType,
        sourceKey: event.sourceKey,
        occurredAt: event.occurredAt,
        receivedAt: event.receivedAt,
        sender,
        title: event.title,
        content: '',
        tags: [],
        metadata,
      },
    },
    redaction: { totalHits: 0, byType: {}, byField: {}, hits: [] },
    ai: {
      status: 'skipped',
      policy: 'inherit',
      aiEnabled: false,
      externalRequestMade: false,
      latencyMs: 0,
      fallbackApplied: false,
    },
    routing,
    rawPayloadEnc: null,
    rawPayloadExpiresAt: null,
    createdAt: nowMs,
  });
}

function sameMailDedupMatch(left: MailDedupMatch, right: MailDedupMatch): boolean {
  return (
    left.firstEventId === right.firstEventId &&
    left.firstAccountId === right.firstAccountId &&
    left.accountId === right.accountId &&
    left.mode === right.mode &&
    left.scope === right.scope &&
    left.windowMinutes === right.windowMinutes &&
    left.stripForwardHeaders === right.stripForwardHeaders &&
    (left.groupName ?? null) === (right.groupName ?? null)
  );
}

function buildAuditFilter(filter: AuditListFilter): SQL | undefined {
  const conditions: SQL[] = [];
  if (filter.sourceKey) conditions.push(eq(eventAudits.sourceKey, filter.sourceKey));
  if (filter.status) conditions.push(eq(eventAudits.status, filter.status));
  if (filter.aiStatus) conditions.push(eq(eventAudits.aiStatus, filter.aiStatus));
  if (filter.eventId) conditions.push(eq(eventAudits.eventId, filter.eventId));
  if (filter.from !== undefined) conditions.push(gte(eventAudits.createdAt, filter.from));
  if (filter.to !== undefined) conditions.push(lte(eventAudits.createdAt, filter.to));
  return conditions.length > 0 ? and(...conditions) : undefined;
}

function mapAuditListRow(row: {
  id: string;
  eventId: string;
  sourceKey: string;
  sourceType: string | null;
  origin: string;
  status: string;
  aiStatus: string;
  occurredAt: string;
  receivedAt: string;
  createdAt: number;
  hasRawPayload: number;
  subject: string | null;
  senderName: string | null;
  senderAddress: string | null;
  recipientName: string | null;
  recipientAddress: string | null;
  sourceMailbox: string | null;
  sourceMailboxAddress: string | null;
  sourceFolder: string | null;
  sourceAccountId: string | null;
}): EventAuditListItem {
  return {
    id: row.id,
    eventId: row.eventId,
    sourceKey: row.sourceKey,
    sourceType: row.sourceType,
    origin: row.origin === 'internal' ? ('internal' as const) : ('hook' as const),
    status: row.status as AuditStatus,
    aiStatus: row.aiStatus as AiPipelineStatus,
    occurredAt: row.occurredAt,
    receivedAt: row.receivedAt,
    createdAt: row.createdAt,
    hasRawPayload: row.hasRawPayload !== 0,
    ...previewFromRaw(row),
  };
}

const previewColumns = {
  id: eventAudits.id,
  eventId: eventAudits.eventId,
  sourceKey: eventAudits.sourceKey,
  sourceType: eventAudits.sourceType,
  origin: eventAudits.origin,
  status: eventAudits.status,
  aiStatus: eventAudits.aiStatus,
  occurredAt: eventAudits.occurredAt,
  receivedAt: eventAudits.receivedAt,
  createdAt: eventAudits.createdAt,
  hasRawPayload: sql<number>`case when ${eventAudits.rawPayloadEnc} is null then 0 else 1 end`,
  subject: sql<string | null>`json_extract(${eventAudits.stageNormalizedJson}, '$.event.title')`,
  senderName: sql<
    string | null
  >`json_extract(${eventAudits.stageNormalizedJson}, '$.event.sender.name')`,
  senderAddress: sql<
    string | null
  >`json_extract(${eventAudits.stageNormalizedJson}, '$.event.sender.address')`,
  recipientName: sql<
    string | null
  >`json_extract(${eventAudits.stageNormalizedJson}, '$.event.metadata.recipientName')`,
  recipientAddress: sql<
    string | null
  >`json_extract(${eventAudits.stageNormalizedJson}, '$.event.metadata.recipientAddress')`,
  sourceMailbox: sql<
    string | null
  >`json_extract(${eventAudits.stageNormalizedJson}, '$.event.metadata.accountName')`,
  sourceMailboxAddress: sql<
    string | null
  >`json_extract(${eventAudits.stageNormalizedJson}, '$.event.metadata.accountAddress')`,
  sourceFolder: sql<
    string | null
  >`json_extract(${eventAudits.stageNormalizedJson}, '$.event.metadata.folder')`,
  sourceAccountId: sql<
    string | null
  >`json_extract(${eventAudits.stageNormalizedJson}, '$.event.metadata.accountId')`,
};

export function listEventAuditsWithRouting(
  handle: WebhookHubDbHandle,
  filter: AuditListFilter,
): { items: Array<EventAuditListItem & { routing: AuditRoutingStage }>; total: number } {
  const where = buildAuditFilter(filter);
  const items = handle.db
    .select({ ...previewColumns, stageRoutingJson: eventAudits.stageRoutingJson })
    .from(eventAudits)
    .where(where)
    .orderBy(desc(eventAudits.createdAt), desc(eventAudits.id))
    .limit(filter.limit)
    .offset(filter.offset)
    .all()
    .map((row) => ({
      ...mapAuditListRow(row),
      routing: parseJsonColumn<AuditRoutingStage>(row.stageRoutingJson, 'stage_routing_json'),
    }));

  const totalRow = handle.db.select({ value: count() }).from(eventAudits).where(where).get();
  return { items, total: Number(totalRow?.value ?? 0) };
}

export function listEventAudits(
  handle: WebhookHubDbHandle,
  filter: AuditListFilter,
): { items: EventAuditListItem[]; total: number } {
  const where = buildAuditFilter(filter);
  const items = handle.db
    .select(previewColumns)
    .from(eventAudits)
    .where(where)
    .orderBy(desc(eventAudits.createdAt), desc(eventAudits.id))
    .limit(filter.limit)
    .offset(filter.offset)
    .all()
    .map(mapAuditListRow);

  const totalRow = handle.db.select({ value: count() }).from(eventAudits).where(where).get();
  return { items, total: Number(totalRow?.value ?? 0) };
}

export interface AuditReferenceSummary {
  subject: string;
  senderName: string | null;
  senderAddress: string | null;
}

export interface AuditMailboxDirectoryEntry {
  name: string;
  address: string;
}

/** First-email references are limited to original internal mail records. */
export function findAuditReferencesByEventIds(
  handle: WebhookHubDbHandle,
  eventIds: readonly string[],
): Map<string, AuditReferenceSummary> {
  const ids = Array.from(new Set(eventIds.map((id) => id.trim()).filter(Boolean)));
  if (ids.length === 0) return new Map();
  const rows = handle.db
    .select({
      eventId: eventAudits.eventId,
      subject: previewColumns.subject,
      senderName: previewColumns.senderName,
      senderAddress: previewColumns.senderAddress,
    })
    .from(eventAudits)
    .where(
      and(
        inArray(eventAudits.eventId, ids),
        eq(eventAudits.origin, 'internal'),
        eq(eventAudits.sourceType, 'email'),
        sql`${eventAudits.status} <> 'deduplicated'`,
      ),
    )
    .orderBy(asc(eventAudits.createdAt), asc(eventAudits.id))
    .all();
  const picked = new Map<string, AuditReferenceSummary>();
  for (const row of rows) {
    if (!picked.has(row.eventId))
      picked.set(row.eventId, {
        subject: sanitizeAuditPreviewText(row.subject, AUDIT_PREVIEW_LIMITS.subjectChars),
        senderName: nullablePreviewText(row.senderName, AUDIT_PREVIEW_LIMITS.senderNameChars),
        senderAddress: nullablePreviewText(
          row.senderAddress,
          AUDIT_PREVIEW_LIMITS.senderAddressChars,
        ),
      });
  }
  return picked;
}

/**
 * Projects historical deduplicated rows at read time: reference subject/sender come from the
 * first email, while the collecting mailbox comes from this row's own accountId. Recipient fields
 * are never copied from the first email or inferred from the mailbox.
 */
export function applyAuditDedupDisplay<
  T extends EventAuditListItem & { routing?: AuditRoutingStage },
>(
  item: T,
  references: ReadonlyMap<string, AuditReferenceSummary>,
  mailboxes: ReadonlyMap<string, AuditMailboxDirectoryEntry>,
): T {
  const match = item.routing?.dedup;
  if (!match) return item;
  const accountId = item.sourceAccountId ?? match.accountId;
  const mailbox = mailboxes.get(accountId);
  const reference = references.get(match.firstEventId);
  const firstMailbox = 'normalized' in item ? mailboxes.get(match.firstAccountId) : undefined;
  const dedupReference: AuditDedupReference = {
    ...(firstMailbox ? { mailbox: { accountId: match.firstAccountId, ...firstMailbox } } : {}),
    eventId: match.firstEventId,
    available: reference !== undefined,
    subject: reference?.subject ?? '',
    senderName: reference?.senderName ?? null,
    senderAddress: reference?.senderAddress ?? null,
  };
  const dedupMailbox: AuditDedupMailbox = {
    accountId,
    name: item.sourceMailbox ?? mailbox?.name ?? null,
    address: item.sourceMailboxAddress ?? mailbox?.address ?? null,
  };
  return {
    ...item,
    dedupReference,
    dedupMailbox,
    sourceMailbox: dedupMailbox.name,
    sourceMailboxAddress: dedupMailbox.address,
  };
}

export function findEventAudit(
  handle: WebhookHubDbHandle,
  id: string,
): (EventAuditRecord & AuditListPreview) | undefined {
  const row = handle.db.select().from(eventAudits).where(eq(eventAudits.id, id)).get();
  return row ? rowToRecord(row) : undefined;
}

/** Returns the optional encrypted raw payload for exact Dry-Run replay. */
export function readAuditRawPayload(
  handle: WebhookHubDbHandle,
  id: string,
  encryptKey: string,
): Buffer | undefined {
  const row = handle.db
    .select({ rawPayloadEnc: eventAudits.rawPayloadEnc })
    .from(eventAudits)
    .where(eq(eventAudits.id, id))
    .get();
  if (!row?.rawPayloadEnc) return undefined;
  return Buffer.from(
    decryptSecret(row.rawPayloadEnc, encryptKey, auditRawPayloadAad(id)),
    'base64',
  );
}

export interface AuditPruneResult {
  deleted: number;
  rawPayloadsCleared: number;
}

/**
 * Deletes audit rows past their overall retention and clears expired raw-payload columns. Both
 * operations are idempotent and return row counts for logging.
 */
export function pruneAudits(
  handle: WebhookHubDbHandle,
  options: { nowMs: number; retentionDays: number },
): AuditPruneResult {
  const cutoff = options.nowMs - options.retentionDays * 24 * 60 * 60 * 1000;
  const deleted = handle.db
    .delete(eventAudits)
    .where(lt(eventAudits.createdAt, cutoff))
    .returning({ id: eventAudits.id })
    .all().length;
  const rawPayloadsCleared = handle.db
    .update(eventAudits)
    .set({ rawPayloadEnc: null, rawPayloadExpiresAt: null })
    .where(lte(eventAudits.rawPayloadExpiresAt, options.nowMs))
    .returning({ id: eventAudits.id })
    .all().length;
  return { deleted, rawPayloadsCleared };
}
