import type { Hono } from 'hono';
import { z } from 'zod';
import { getAiReadiness } from '../ai/readiness';
import {
  listSourceNotificationStates,
  makeSourceRef,
  parseSourceRef,
  setSourceNotificationPaused,
  summarizeSourceNotifications,
  upsertSimpleSourceNotification,
  type SourceNotificationSummary,
} from '../routing/source-binding';
import { listRoutingRules } from '../routing/store';
import { ROUTING_MODES } from '../routing/types';
import type { WebhookHubRuntime } from '../runtime';
import { listSources } from '../sources/repository';
import { formatZodIssues } from './validation';

const pauseSchema = z.object({
  sourceRef: z.string().trim().min(1).max(200),
  paused: z.boolean(),
});

const quickNotifySchema = z.object({
  sourceRef: z.string().trim().min(1).max(200),
  sourceLabel: z.string().trim().max(120).optional(),
  mode: z.enum(ROUTING_MODES),
  targetChannelAliases: z.array(z.string().trim().min(1).max(120)).min(1).max(20),
  ruleId: z.string().trim().min(1).max(128).optional(),
  resume: z.boolean().optional(),
  expectedVersion: z.number().int().positive().optional(),
});

export function registerAdminSourceNotificationRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/sources/notifications', async (c) => {
    const [mailboxDiscovery] = await Promise.all([
      runtime.mailSources.listMailboxes().catch(() => ({
        paired: false,
        sourceKey: 'mail-collector' as const,
        mailboxes: [],
        fetchedAt: null,
        stale: true,
      })),
    ]);
    const webhookSources = listSources(runtime.db);
    const rules = listRoutingRules(runtime.db);
    const states = listSourceNotificationStates(runtime.db);
    const summaryContext = {
      mailboxIds: mailboxDiscovery.mailboxes.map((m) => m.id),
      webhooks: webhookSources.map((s) => ({ key: s.key, sourceType: s.sourceType })),
    };

    const items: Record<string, SourceNotificationSummary> = {};
    for (const mailbox of mailboxDiscovery.mailboxes) {
      const ref = makeSourceRef('mailbox', mailbox.id);
      items[ref] = summarizeSourceNotifications(ref, rules, states.get(ref), summaryContext);
    }
    for (const source of webhookSources) {
      const ref = makeSourceRef('webhook', source.key);
      items[ref] = summarizeSourceNotifications(
        ref,
        rules,
        states.get(ref),
        summaryContext,
        source.sourceType,
      );
    }
    return c.json({ ok: true, notifications: items });
  });

  app.put('/api/sources/notifications/pause', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = pauseSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid pause payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    if (!parseSourceRef(parsed.data.sourceRef)) {
      return c.json({ ok: false, error: 'Invalid sourceRef' }, 400);
    }
    const state = setSourceNotificationPaused(
      runtime.db,
      parsed.data.sourceRef,
      parsed.data.paused,
      runtime.now(),
    );
    return c.json({ ok: true, state });
  });

  app.put('/api/sources/notifications/quick', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = quickNotifySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid quick notification payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }
    const now = runtime.now();
    const result = runtime.db.client.transaction(() => {
      const saved = upsertSimpleSourceNotification(
        runtime.db,
        parsed.data,
        getAiReadiness(runtime.db),
        now,
      );
      if (saved.ok && parsed.data.resume) {
        setSourceNotificationPaused(runtime.db, parsed.data.sourceRef, false, now);
      }
      return saved;
    })();
    if (!result.ok) {
      return c.json(
        {
          ok: false,
          code: result.code,
          error: result.error,
          ...(result.currentRule ? { currentRule: result.currentRule } : {}),
          ...(result.readiness ? { readiness: result.readiness } : {}),
        },
        result.status,
      );
    }
    return c.json({ ok: true, rule: result.rule });
  });
}
