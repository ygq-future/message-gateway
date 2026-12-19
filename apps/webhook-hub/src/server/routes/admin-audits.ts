import { messageDeliveryQuerySchema, type GatewayDeliveryStatusItem } from '@mg/shared';
import type { Hono } from 'hono';
import { z } from 'zod';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_OFFSET, MAX_PAGE_SIZE } from '../../defaults';
import { AI_PIPELINE_STATUSES } from '../ai/pipeline';
import {
  deriveMessageOutcome,
  extractDispatchIds,
  MESSAGE_OUTCOMES,
  type GatewayDeliveryLookupOutcome,
  type OutcomeTarget,
} from '../audit/delivery-status';
import {
  applyAuditDedupDisplay,
  findAuditReferencesByEventIds,
  findEventAudit,
  listEventAuditsWithRouting,
  readAuditPageByIds,
  type AuditMailboxDirectoryEntry,
} from '../audit/store';
import { AUDIT_STATUSES, type AuditRoutingStage, type EventAuditListItem } from '../audit/types';
import { findMailJobByEventId } from '../mail-queue/store';
import type { WebhookHubRuntime } from '../runtime';
import { formatZodIssues } from './validation';

const auditQuerySchema = z.object({
  sourceKey: z.string().trim().min(1).max(128).optional(),
  status: z.enum(AUDIT_STATUSES).optional(),
  outcome: z.enum(MESSAGE_OUTCOMES).optional(),
  aiStatus: z.enum(AI_PIPELINE_STATUSES).optional(),
  eventId: z.string().trim().min(1).max(128).optional(),
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  offset: z.coerce.number().int().min(0).max(MAX_PAGE_OFFSET).default(0),
});

export const historyQuerySchema = messageDeliveryQuerySchema
  .extend({
    auditStatus: auditQuerySchema.shape.status,
    aiStatus: auditQuerySchema.shape.aiStatus,
    outcome: auditQuerySchema.shape.outcome,
    offset: auditQuerySchema.shape.offset,
  })
  .refine(({ from, to }) => from === undefined || to === undefined || from <= to);

export async function readHistoryAudits(
  runtime: WebhookHubRuntime,
  ids: string[],
  targets: (eventId: string) => OutcomeTarget[],
  channel?: string,
) {
  const rows = readAuditPageByIds(runtime.db, ids);
  const previews = await projectAuditRows(runtime, rows);
  return new Map(
    previews.map(({ item, routing }) => [
      item.id,
      {
        ...item,
        deliveryOutcome: deriveMessageOutcome(
          item.status,
          channel
            ? {
                ...routing,
                routes: routing.routes.filter(
                  (route) =>
                    route.channelAlias === channel || route.channelAliases?.includes(channel),
                ),
              }
            : routing,
          { ok: true, deliveries: targets(item.eventId) },
          item.eventId,
        ),
      },
    ]),
  );
}

async function projectAuditRows(
  runtime: WebhookHubRuntime,
  rows: Array<EventAuditListItem & { routing: AuditRoutingStage }>,
) {
  const originals = rows.flatMap((row) =>
    row.routing.dedup ? [row.routing.dedup.firstEventId] : [],
  );
  const references = findAuditReferencesByEventIds(runtime.db, originals);
  const directory = originals.length
    ? await loadAuditMailboxDirectory(runtime)
    : new Map<string, AuditMailboxDirectoryEntry>();
  return rows.map((row) => {
    const { routing, ...item } = applyAuditDedupDisplay(row, references, directory);
    return { routing, item };
  });
}

const OUTCOME_SCAN_CAP = 500;
const GATEWAY_LOOKUP_BATCH_SIZE = 100;

async function loadAuditMailboxDirectory(
  runtime: WebhookHubRuntime,
): Promise<Map<string, AuditMailboxDirectoryEntry>> {
  const directory = new Map<string, AuditMailboxDirectoryEntry>();
  try {
    const discovery = await runtime.mailSources.listMailboxes();
    for (const mailbox of discovery.mailboxes) {
      directory.set(mailbox.id, { name: mailbox.name, address: mailbox.emailAddress });
    }
  } catch (error) {
    runtime.logger.warn('audit', 'Failed to resolve collecting mailboxes', {
      error: String(error),
    });
  }
  return directory;
}

async function batchLookupDeliveries(
  runtime: WebhookHubRuntime,
  rows: ReadonlyArray<{ status: string; eventId: string; routing: AuditRoutingStage }>,
): Promise<GatewayDeliveryLookupOutcome> {
  const dispatchIds = new Set<string>();
  const legacyEventIds = new Set<string>();
  for (const row of rows) {
    if (row.status !== 'dispatched') continue;
    const ids = extractDispatchIds(row.routing);
    if (ids.length > 0) {
      for (const id of ids) dispatchIds.add(id);
    } else {
      legacyEventIds.add(row.eventId);
    }
  }
  const allDispatchIds = Array.from(dispatchIds);
  const allEventIds = Array.from(legacyEventIds);
  if (allDispatchIds.length === 0 && allEventIds.length === 0) {
    return { ok: true, deliveries: [] };
  }

  const combined: GatewayDeliveryStatusItem[] = [];
  for (let i = 0; i < Math.max(allDispatchIds.length, 1); i += GATEWAY_LOOKUP_BATCH_SIZE) {
    const batchDispatchIds = allDispatchIds.slice(i, i + GATEWAY_LOOKUP_BATCH_SIZE);
    const batchEventIds = i === 0 ? allEventIds.slice(0, GATEWAY_LOOKUP_BATCH_SIZE) : [];
    if (batchDispatchIds.length === 0 && batchEventIds.length === 0) break;
    const result = await runtime.gateway.lookupDeliveries({
      dispatchIds: batchDispatchIds,
      eventIds: batchEventIds,
    });
    if (!result.ok) return result;
    combined.push(...result.deliveries);
  }
  return { ok: true, deliveries: combined };
}

export function registerAdminAuditRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/audits', async (c) => {
    const parsed = auditQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid audit query', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    const { limit, offset, outcome, ...filter } = parsed.data;
    const queryWindow = outcome
      ? { ...filter, limit: OUTCOME_SCAN_CAP, offset: 0 }
      : { ...filter, limit, offset };
    const { items: rawItems, total: rawTotal } = listEventAuditsWithRouting(
      runtime.db,
      queryWindow,
    );

    const [gwLookup, previews] = await Promise.all([
      batchLookupDeliveries(runtime, rawItems),
      projectAuditRows(runtime, rawItems),
    ]);
    const enriched = previews.map(({ routing, item }) => {
      return {
        ...item,
        deliveryOutcome: deriveMessageOutcome(item.status, routing, gwLookup, item.eventId),
      };
    });

    const gatewayState = gwLookup.ok
      ? { online: true as const }
      : { online: false as const, error: gwLookup.error };

    if (outcome) {
      const filtered = enriched.filter((item) => item.deliveryOutcome.outcome === outcome);
      return c.json({
        ok: true,
        items: filtered.slice(offset, offset + limit),
        total: filtered.length,
        limit,
        offset,
        gatewayState,
      });
    }

    return c.json({ ok: true, items: enriched, total: rawTotal, limit, offset, gatewayState });
  });

  app.get('/api/audits/:id', async (c) => {
    const audit = findEventAudit(runtime.db, c.req.param('id'));
    if (!audit) return c.json({ ok: false, error: 'Audit record not found' }, 404);

    const dispatchIds = extractDispatchIds(audit.routing);
    const dedupMatch = audit.routing.dedup;
    const references = dedupMatch
      ? findAuditReferencesByEventIds(runtime.db, [dedupMatch.firstEventId])
      : new Map();
    const [gwLookup, mailboxes]: [
      GatewayDeliveryLookupOutcome,
      Map<string, AuditMailboxDirectoryEntry>,
    ] = await Promise.all([
      audit.status === 'dispatched'
        ? runtime.gateway.lookupDeliveries({
            dispatchIds,
            eventIds: [audit.eventId],
          })
        : Promise.resolve<GatewayDeliveryLookupOutcome>({ ok: true, deliveries: [] }),
      dedupMatch
        ? loadAuditMailboxDirectory(runtime)
        : Promise.resolve(new Map<string, AuditMailboxDirectoryEntry>()),
    ]);
    const displayAudit = applyAuditDedupDisplay(audit, references, mailboxes);

    const deliveryOutcome = deriveMessageOutcome(
      audit.status,
      audit.routing,
      gwLookup,
      audit.eventId,
    );
    const dispatchSet = new Set(dispatchIds);
    const deliveries = gwLookup.ok
      ? gwLookup.deliveries.filter((item) =>
          dispatchSet.size > 0 ? dispatchSet.has(item.dispatchId) : item.eventId === audit.eventId,
        )
      : [];
    const gatewayState = gwLookup.ok
      ? { online: true as const }
      : { online: false as const, error: gwLookup.error };

    let mailCallback:
      | {
          mailJobStatus: string;
          callbackStatus: string;
          callbackAttempts: number;
          callbackError: string | null;
          mailCollectorOnline: boolean;
          outboxStatus: string | null;
          outboxError: string | null;
        }
      | undefined;

    if (audit.origin === 'internal') {
      const job = findMailJobByEventId(runtime.db, audit.eventId);
      const outbox = await runtime.mailSources.lookupOutbox([audit.eventId]);
      const remoteItem = outbox.ok
        ? outbox.items.find((entry) => entry.eventId === audit.eventId)
        : undefined;
      mailCallback = {
        mailJobStatus: job?.status ?? 'pruned',
        callbackStatus: job?.callbackStatus ?? 'unknown',
        callbackAttempts: job?.callbackAttemptCount ?? 0,
        callbackError: job?.callbackLastError ?? null,
        mailCollectorOnline: outbox.ok,
        outboxStatus: remoteItem?.status ?? null,
        outboxError: remoteItem?.lastError ?? outbox.error ?? null,
      };
    }

    const { providerOutput: _providerOutput, ...ai } = displayAudit.ai;
    return c.json({
      ok: true,
      audit: { ...displayAudit, ai },
      deliveryOutcome,
      deliveries,
      gatewayState,
      ...(mailCallback ? { mailCallback } : {}),
    });
  });

  app.post('/api/audits/:id/deliveries/:deliveryId/retry', async (c) => {
    const audit = findEventAudit(runtime.db, c.req.param('id'));
    if (!audit) return c.json({ ok: false, error: 'Audit record not found' }, 404);

    const deliveryId = c.req.param('deliveryId');
    const dispatchIds = extractDispatchIds(audit.routing);
    const lookup = await runtime.gateway.lookupDeliveries({
      dispatchIds,
      eventIds: [audit.eventId],
    });
    if (!lookup.ok) {
      return c.json({ ok: false, offline: lookup.offline, error: lookup.error }, 503);
    }

    const dispatchSet = new Set(dispatchIds);
    const owned = lookup.deliveries.find(
      (item) =>
        item.id === deliveryId &&
        (dispatchSet.size > 0 ? dispatchSet.has(item.dispatchId) : item.eventId === audit.eventId),
    );
    if (!owned) {
      return c.json({ ok: false, error: 'Delivery record does not belong to this message' }, 404);
    }

    const res = await runtime.gateway.forwardJson(
      'POST',
      `/internal/v1/deliveries/${encodeURIComponent(deliveryId)}/retry`,
    );
    return c.json(res.data, res.status as 200);
  });
}
