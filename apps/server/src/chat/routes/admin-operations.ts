import { parseJsonBody, redactProxyCredentials } from '@mg/shared';
import { PAGINATION_DEFAULTS } from '../defaults';
import type { Hono } from 'hono';
import { z } from 'zod';
import { gatewaySettingsPatchSchema, readGatewaySettings, updateGatewaySettings } from '../db';
import type { ChatGatewayRuntime } from '../runtime';

const batchRedriveSchema = z.object({
  ids: z.array(z.string().trim().min(1)).max(PAGINATION_DEFAULTS.redriveMaxIds).optional(),
  status: z.enum(['dead_letter', 'retrying']).optional(),
  providerAccountId: z.string().trim().min(1).optional(),
  channelAlias: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(PAGINATION_DEFAULTS.redriveMaxLimit).optional(),
});

export function registerAdminOperationRoutes(app: Hono, runtime: ChatGatewayRuntime): void {
  // ---------------------------------------------------------------------------
  // Delivery Manual Redrive (used by unified message history)
  // ---------------------------------------------------------------------------
  app.post('/deliveries/redrive', async (c) => {
    const parsed = await parseJsonBody(c, batchRedriveSchema, 'Invalid batch redrive payload', {
      allowEmpty: true,
    });
    if (!parsed.ok) return parsed.response;
    const parsedInput = parsed.data;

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
      settings: {
        ...settings,
        defaultProxyUrl: settings.defaultProxyUrl
          ? redactProxyCredentials(settings.defaultProxyUrl)
          : null,
      },
      runtime: {
        mode: runtime.secrets.mode,
        canChangePassword: runtime.secrets.changeAdminPassword !== undefined,
      },
    });
  });

  app.patch('/settings', async (c) => {
    const parsed = await parseJsonBody(c, gatewaySettingsPatchSchema, 'Invalid settings payload');
    if (!parsed.ok) return parsed.response;

    try {
      const updated = updateGatewaySettings(
        runtime.db,
        parsed.data,
        runtime.now(),
        runtime.secrets.encryptKey,
      );
      return c.json({
        ok: true,
        settings: {
          ...updated,
          defaultProxyUrl: updated.defaultProxyUrl
            ? redactProxyCredentials(updated.defaultProxyUrl)
            : null,
        },
      });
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
