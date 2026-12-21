import { readJsonBody, formatZodIssues } from '@mg/shared';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  listPausedSourceStates,
  parseSourceRef,
  resumeSourceNotification,
} from '../routing/source-binding';
import type { WebhookHubRuntime } from '../runtime';

const resumeSchema = z.object({
  sourceRef: z.string().trim().min(1).max(200),
});

/** Legacy source pauses remain readable and can be resumed once; no new pauses can be created. */
export function registerAdminSourceNotificationRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/sources/notifications/paused', (c) => {
    return c.json({ ok: true, paused: listPausedSourceStates(runtime.db) });
  });

  app.put('/api/sources/notifications/resume', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = resumeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid resume payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    if (!parseSourceRef(parsed.data.sourceRef)) {
      return c.json({ ok: false, error: 'Invalid sourceRef' }, 400);
    }
    const state = resumeSourceNotification(runtime.db, parsed.data.sourceRef, runtime.now());
    return c.json({ ok: true, state });
  });
}
