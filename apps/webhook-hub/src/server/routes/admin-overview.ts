import { count, eq, gte } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { DEFAULT_OVERVIEW_HOURS, MAX_OVERVIEW_HOURS } from '../../defaults';
import { getAiMasterSwitch } from '../ai/providers';
import { AUDIT_FILTER_STATUSES } from '../audit/types';
import { getAiReadiness } from '../ai/readiness';
import { aiProviders, eventAudits, redactionRules, routingRules, sources } from '../db/schema';
import type { WebhookHubRuntime } from '../runtime';
import { getAuditRetentionDays } from '../settings';
import { formatZodIssues } from './validation';

const overviewQuerySchema = z.object({
  hours: z.coerce.number().int().min(1).max(MAX_OVERVIEW_HOURS).default(DEFAULT_OVERVIEW_HOURS),
});

/**
 * Read-only overview aggregation backing the Webhook Hub dashboard: audit outcome counts for a
 * rolling window plus the configuration inventory shown beside the dual-port health status.
 */
export function registerAdminOverviewRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/overview', (c) => {
    const parsed = overviewQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid overview query', issues: formatZodIssues(parsed.error) },
        400,
      );
    }

    const since = runtime.now() - parsed.data.hours * 60 * 60 * 1000;
    const statusRows = runtime.db.db
      .select({ status: eventAudits.status, value: count() })
      .from(eventAudits)
      .where(gte(eventAudits.createdAt, since))
      .groupBy(eventAudits.status)
      .all();
    const byStatus: Record<string, number> = {};
    for (const row of statusRows) {
      byStatus[row.status] = Number(row.value);
    }

    const suppressedCount =
      (byStatus.suppressed ?? 0) +
      AUDIT_FILTER_STATUSES.reduce((total, status) => total + (byStatus[status] ?? 0), 0);

    const sourcesRow = runtime.db.db.select({ value: count() }).from(sources).get();
    const enabledSourcesRow = runtime.db.db
      .select({ value: count() })
      .from(sources)
      .where(eq(sources.enabled, true))
      .get();
    const redactionRow = runtime.db.db.select({ value: count() }).from(redactionRules).get();
    const providersRow = runtime.db.db.select({ value: count() }).from(aiProviders).get();
    const routingRow = runtime.db.db.select({ value: count() }).from(routingRules).get();

    return c.json({
      ok: true,
      hours: parsed.data.hours,
      since,
      audits: {
        ingress: statusRows.reduce((total, row) => total + Number(row.value), 0),
        filtered: suppressedCount + (byStatus.dropped ?? 0),
        degraded: byStatus.dispatch_failed ?? 0,
        dispatched: byStatus.dispatched ?? 0,
        suppressed: suppressedCount,
        dropped: byStatus.dropped ?? 0,
        dispatchFailed: byStatus.dispatch_failed ?? 0,
        unrouted: byStatus.unrouted ?? 0,
      },
      aiMasterEnabled: getAiMasterSwitch(runtime.db),
      aiReadiness: getAiReadiness(runtime.db),
      /** Durable internal-mail queue depth; `callbacksPending` means Mail has not confirmed yet. */
      mailQueue: runtime.mailQueue.stats(),
      counts: {
        sources: Number(sourcesRow?.value ?? 0),
        sourcesEnabled: Number(enabledSourcesRow?.value ?? 0),
        redactionRules: Number(redactionRow?.value ?? 0),
        aiProviders: Number(providersRow?.value ?? 0),
        routingRules: Number(routingRow?.value ?? 0),
      },
      settings: {
        auditRetentionDays: getAuditRetentionDays(runtime.db),
      },
    });
  });
}
