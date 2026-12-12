import type { Hono } from 'hono';
import {
  getAuditRetentionDays,
  getStoredGatewayBaseUrl,
  resolveGatewayBaseUrl,
  setAuditRetentionDays,
  setGatewayBaseUrl,
  SettingValidationError,
} from '../settings';
import { z } from 'zod';
import type { WebhookHubRuntime } from '../runtime';
import { formatZodIssues } from './validation';

const updateSettingsSchema = z
  .object({
    gatewayBaseUrl: z.string().trim().min(1).max(2048).optional(),
    auditRetentionDays: z.number().int().optional(),
  })
  .refine((value) => value.gatewayBaseUrl !== undefined || value.auditRetentionDays !== undefined, {
    error: 'Provide gatewayBaseUrl and/or auditRetentionDays',
  });

export function registerAdminSettingsRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/settings', (c) => {
    return c.json({
      ok: true,
      gatewayBaseUrl: resolveGatewayBaseUrl(runtime.db, runtime.defaultGatewayBaseUrl),
      gatewayBaseUrlConfigured: getStoredGatewayBaseUrl(runtime.db) !== undefined,
      auditRetentionDays: getAuditRetentionDays(runtime.db),
    });
  });

  app.put('/api/settings', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = updateSettingsSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid settings payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    try {
      if (parsed.data.gatewayBaseUrl !== undefined) {
        setGatewayBaseUrl(runtime.db, parsed.data.gatewayBaseUrl, runtime.now());
      }
      if (parsed.data.auditRetentionDays !== undefined) {
        setAuditRetentionDays(runtime.db, parsed.data.auditRetentionDays, runtime.now());
      }
    } catch (err) {
      if (err instanceof SettingValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }
    return c.json({
      ok: true,
      gatewayBaseUrl: resolveGatewayBaseUrl(runtime.db, runtime.defaultGatewayBaseUrl),
      gatewayBaseUrlConfigured: getStoredGatewayBaseUrl(runtime.db) !== undefined,
      auditRetentionDays: getAuditRetentionDays(runtime.db),
    });
  });

  app.post('/api/settings/gateway-test', async (c) => {
    const startedAt = runtime.now();
    const sync = await runtime.gateway.listChannels({ force: true });
    return c.json({
      ok: true,
      reachable: !sync.stale,
      latencyMs: runtime.now() - startedAt,
      channels: sync.channels,
      fetchedAt: sync.fetchedAt,
      stale: sync.stale,
      error: sync.error ?? null,
    });
  });
}
