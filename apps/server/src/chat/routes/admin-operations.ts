import { readJsonBody } from '@mg/shared';
import { PAGINATION_DEFAULTS } from '../defaults';
import { desc, inArray, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  deliveryJobs,
  gatewaySettingsPatchSchema,
  readGatewaySettings,
  updateGatewaySettings,
} from '../db';
import type { ChatGatewayRuntime } from '../runtime';

const batchRedriveSchema = z.object({
  ids: z.array(z.string().trim().min(1)).max(PAGINATION_DEFAULTS.redriveMaxIds).optional(),
  status: z.enum(['dead_letter', 'retrying']).optional(),
  providerAccountId: z.string().trim().min(1).optional(),
  channelAlias: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(PAGINATION_DEFAULTS.redriveMaxLimit).optional(),
});

export function readDeliveryJobs(runtime: ChatGatewayRuntime, ids: string[]) {
  if (!ids.length) return [];
  return (
    runtime.db.db
      .select()
      .from(deliveryJobs)
      // A single event may fan out to many bindings. Keep the parameter count independent of fan-out.
      .where(inArray(deliveryJobs.id, sql`(SELECT value FROM json_each(${JSON.stringify(ids)}))`))
      .orderBy(desc(deliveryJobs.createdAt), desc(deliveryJobs.id))
      .all()
  );
}

export function registerAdminOperationRoutes(app: Hono, runtime: ChatGatewayRuntime): void {
  // ---------------------------------------------------------------------------
  // Delivery Manual Redrive (used by unified message history)
  // ---------------------------------------------------------------------------
  app.post('/deliveries/redrive', async (c) => {
    const rawText = await c.req.text();
    let parsedInput: z.infer<typeof batchRedriveSchema> = {};

    if (rawText.trim().length > 0) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
      }
      const parsed = batchRedriveSchema.safeParse(parsedJson);
      if (!parsed.success) {
        return c.json(
          {
            ok: false,
            error: 'Invalid batch redrive payload',
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          },
          400,
        );
      }
      parsedInput = parsed.data;
    }

    const result = runtime.worker.redriveBatch(parsedInput);
    return c.json({
      ok: true,
      redrivenCount: result.redrivenCount,
      ids: result.ids,
    });
  });

  app.post('/deliveries/:id/redrive', (c) => {
    const id = c.req.param('id');
    const outcome = runtime.worker.redriveJob(id);
    if (!outcome.ok) {
      if (outcome.reason === 'not_found') {
        return c.json({ ok: false, error: 'Delivery job not found' }, 404);
      }
      return c.json(
        {
          ok: false,
          error: `Delivery job in status "${outcome.currentStatus ?? 'unknown'}" cannot be redriven`,
        },
        409,
      );
    }
    return c.json({ ok: true, delivery: outcome.job });
  });

  // ---------------------------------------------------------------------------
  // System Settings
  // ---------------------------------------------------------------------------
  app.get('/settings', (c) => {
    const settings = readGatewaySettings(runtime.db, runtime.secrets.encryptKey);
    return c.json({
      ok: true,
      settings,
      runtime: {
        mode: runtime.secrets.mode,
        canChangePassword: runtime.secrets.changeAdminPassword !== undefined,
      },
    });
  });

  app.patch('/settings', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = gatewaySettingsPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid settings payload',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
        400,
      );
    }

    try {
      const updated = updateGatewaySettings(runtime.db, parsed.data, runtime.now());
      return c.json({ ok: true, settings: updated });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return c.json(
          {
            ok: false,
            error: 'Invalid settings constraints',
            issues: err.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          },
          400,
        );
      }
      throw err;
    }
  });
}
