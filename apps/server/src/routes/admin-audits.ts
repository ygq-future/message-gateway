import { parseQuery, messageDeliveryQuerySchema, type GatewayDeliveryStatusItem } from '@mg/shared';
import type { Hono } from 'hono';
import { z } from 'zod';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_OFFSET, MAX_PAGE_SIZE } from '@mg/shared/contracts';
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
import type { WebhookHubRuntime } from '../runtime';
import { listSourceNames } from '../sources/repository';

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

export function readHistoryAudits(
  runtime: WebhookHubRuntime,
  ids: string[],
  targets: (eventId: string) => OutcomeTarget[],
  channel?: string,
) {
  const rows = readAuditPageByIds(runtime.db, ids);
  const previews = projectAuditRows(runtime, rows);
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

function projectAuditRows(
  runtime: WebhookHubRuntime,
  rows: Array<EventAuditListItem & { routing: AuditRoutingStage }>,
) {
  const originals = rows.flatMap((row) =>
    row.routing.dedup ? [row.routing.dedup.firstEventId] : [],
  );
  const references = findAuditReferencesByEventIds(runtime.db, originals);
  const directory = originals.length
    ? loadAuditMailboxDirectory(runtime)
    : new Map<string, AuditMailboxDirectoryEntry>();
  const hasHooks = rows.some((row) => row.origin === 'hook');
  const sourceNames = hasHooks ? listSourceNames(runtime.db) : null;
  return rows.map((row) => {
    const { routing, ...item } = applyAuditDedupDisplay(row, references, directory);
    const sourceName =
      item.origin === 'hook' ? (sourceNames?.byKey.get(item.sourceKey) ?? null) : null;
    return {
      routing,
      item: sourceName !== null ? { ...item, sourceName } : item,
    };
  });
}

const OUTCOME_SCAN_CAP = 500;
const GATEWAY_LOOKUP_BATCH_SIZE = 100;

function loadAuditMailboxDirectory(
  runtime: WebhookHubRuntime,
): Map<string, AuditMailboxDirectoryEntry> {
  const directory = new Map<string, AuditMailboxDirectoryEntry>();
  try {
    const discovery = runtime.mailSources.listMailboxes();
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

function batchLookupDeliveries(
  runtime: WebhookHubRuntime,
  rows: ReadonlyArray<{ status: string; eventId: string; routing: AuditRoutingStage }>,
): GatewayDeliveryLookupOutcome {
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
  const totalBatches = Math.max(
    Math.ceil(allDispatchIds.length / GATEWAY_LOOKUP_BATCH_SIZE),
    Math.ceil(allEventIds.length / GATEWAY_LOOKUP_BATCH_SIZE),
  );
  for (let batch = 0; batch < totalBatches; batch += 1) {
    const start = batch * GATEWAY_LOOKUP_BATCH_SIZE;
    const batchDispatchIds = allDispatchIds.slice(start, start + GATEWAY_LOOKUP_BATCH_SIZE);
    const batchEventIds = allEventIds.slice(start, start + GATEWAY_LOOKUP_BATCH_SIZE);
    if (batchDispatchIds.length === 0 && batchEventIds.length === 0) break;
    const result = runtime.gateway.lookupDeliveries({
      dispatchIds: batchDispatchIds,
      eventIds: batchEventIds,
    });
    if (!result.ok) return result;
    combined.push(...result.deliveries);
  }
  return { ok: true, deliveries: combined };
}

export function registerAdminAuditRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/audits', (c) => {
    const parsed = parseQuery(c, auditQuerySchema, 'Invalid audit query');
    if (!parsed.ok) return parsed.response;
    const { limit, offset, outcome, ...filter } = parsed.data;
    const queryWindow = outcome
      ? { ...filter, limit: OUTCOME_SCAN_CAP, offset: 0 }
      : { ...filter, limit, offset };
    const { items: rawItems, total: rawTotal } = listEventAuditsWithRouting(
      runtime.db,
      queryWindow,
    );

    const gwLookup = batchLookupDeliveries(runtime, rawItems);
    const previews = projectAuditRows(runtime, rawItems);
    const enriched = previews.map(({ routing, item }) => {
      return {
        ...item,
        deliveryOutcome: deriveMessageOutcome(item.status, routing, gwLookup, item.eventId),
      };
    });

    if (outcome) {
      const filtered = enriched.filter((item) => item.deliveryOutcome.outcome === outcome);
      return c.json({
        ok: true,
        items: filtered.slice(offset, offset + limit),
        total: filtered.length,
        limit,
        offset,
        gatewayState: { online: true as const },
      });
    }

    return c.json({
      ok: true,
      items: enriched,
      total: rawTotal,
      limit,
      offset,
      gatewayState: { online: true as const },
    });
  });

  app.get('/api/audits/:id', (c) => {
    const audit = findEventAudit(runtime.db, c.req.param('id'));
    if (!audit) return c.json({ ok: false, error: 'Audit record not found' }, 404);

    const dispatchIds = extractDispatchIds(audit.routing);
    const dedupMatch = audit.routing.dedup;
    const references = dedupMatch
      ? findAuditReferencesByEventIds(runtime.db, [dedupMatch.firstEventId])
      : new Map();
    const gwLookup: GatewayDeliveryLookupOutcome =
      audit.status === 'dispatched'
        ? runtime.gateway.lookupDeliveries({
            dispatchIds,
            eventIds: [audit.eventId],
          })
        : { ok: true, deliveries: [] };
    const mailboxes = dedupMatch
      ? loadAuditMailboxDirectory(runtime)
      : new Map<string, AuditMailboxDirectoryEntry>();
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

    const sourceNames = displayAudit.origin === 'hook' ? listSourceNames(runtime.db) : null;
    const sourceName =
      displayAudit.origin === 'hook'
        ? (sourceNames?.byKey.get(displayAudit.sourceKey) ??
          (displayAudit.ingress.sourceId
            ? sourceNames?.byId.get(displayAudit.ingress.sourceId)
            : undefined) ??
          null)
        : null;

    const { providerOutput: _providerOutput, ...ai } = displayAudit.ai;
    return c.json({
      ok: true,
      audit: { ...displayAudit, ...(sourceName !== null ? { sourceName } : {}), ai },
      deliveryOutcome,
      deliveries,
      gatewayState: { online: true as const },
    });
  });

  app.post('/api/audits/:id/deliveries/:deliveryId/retry', (c) => {
    const audit = findEventAudit(runtime.db, c.req.param('id'));
    if (!audit) return c.json({ ok: false, error: 'Audit record not found' }, 404);

    const deliveryId = c.req.param('deliveryId');
    const dispatchIds = extractDispatchIds(audit.routing);
    const lookup = runtime.gateway.lookupDeliveries({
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

    const res = runtime.gateway.retryDelivery(deliveryId);
    return c.json(res.data, res.status as 200);
  });
}
