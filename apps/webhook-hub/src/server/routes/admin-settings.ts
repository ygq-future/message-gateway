import type { Hono } from 'hono';
import { mailDedupSettingsSchema } from '@mg/shared';
import { INTERNAL_MAIL_RETENTION_DAYS_MAX } from '../../defaults';
import { mailDedupSummary, saveMailDedup, clearMailDedup } from '../ingress/mail-dedup';
import {
  getAuditRetentionDays,
  getDefaultProxyUrl,
  getInternalMailRetention,
  getStoredGatewayBaseUrl,
  resolveGatewayBaseUrl,
  setAuditRetentionDays,
  setDefaultProxyUrl,
  setGatewayBaseUrl,
  setInternalMailRetention,
  SettingValidationError,
} from '../settings';
import { z } from 'zod';
import type { WebhookHubRuntime } from '../runtime';
import { formatZodIssues } from './validation';

const internalMailRetentionSchema = z.object({
  retainRawPayload: z.boolean(),
  rawRetentionDays: z.number().int().min(1).max(INTERNAL_MAIL_RETENTION_DAYS_MAX),
});

const updateSettingsSchema = z
  .object({
    defaultProxyUrl: z.union([z.string().trim().max(2048), z.null()]).optional(),
    gatewayBaseUrl: z.string().trim().min(1).max(2048).optional(),
    auditRetentionDays: z.number().int().optional(),
    internalMailRetention: internalMailRetentionSchema.optional(),
  })
  .refine(
    (value) =>
      value.defaultProxyUrl !== undefined ||
      value.gatewayBaseUrl !== undefined ||
      value.auditRetentionDays !== undefined ||
      value.internalMailRetention !== undefined,
    {
      error:
        'Provide defaultProxyUrl, gatewayBaseUrl, auditRetentionDays and/or internalMailRetention',
    },
  );

function readSettings(runtime: WebhookHubRuntime) {
  const gatewayPeer = runtime.resolvePeer('chat-gateway');
  return {
    defaultProxyUrl: getDefaultProxyUrl(runtime.db),
    gatewayBaseUrl:
      gatewayPeer?.url.replace(/\/+$/, '') ??
      resolveGatewayBaseUrl(runtime.db, runtime.defaultGatewayBaseUrl),
    gatewayBaseUrlConfigured: getStoredGatewayBaseUrl(runtime.db) !== undefined,
    gatewayPaired: Boolean(gatewayPeer),
    auditRetentionDays: getAuditRetentionDays(runtime.db),
    internalMailRetention: getInternalMailRetention(runtime.db),
  };
}

export function registerAdminSettingsRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  const summary = () => mailDedupSummary(runtime.db, runtime.now());
  app.get('/api/settings/mail-dedup', (c) => c.json(summary()));
  app.put('/api/settings/mail-dedup', async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const result = mailDedupSettingsSchema.safeParse(raw);
    if (!result.success)
      return c.json(
        {
          ok: false,
          error: 'Invalid mail deduplication settings',
          issues: formatZodIssues(result.error),
        },
        400,
      );
    saveMailDedup(runtime.db, result.data, runtime.now());
    return c.json(summary());
  });
  app.delete('/api/settings/mail-dedup/records', (c) => {
    clearMailDedup(runtime.db);
    return c.json(summary());
  });

  app.get('/api/settings', (c) => {
    return c.json({ ok: true, ...readSettings(runtime) });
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
      if (parsed.data.defaultProxyUrl !== undefined) {
        setDefaultProxyUrl(runtime.db, parsed.data.defaultProxyUrl, runtime.now());
      }
      if (parsed.data.gatewayBaseUrl !== undefined) {
        setGatewayBaseUrl(runtime.db, parsed.data.gatewayBaseUrl, runtime.now());
      }
      if (parsed.data.auditRetentionDays !== undefined) {
        setAuditRetentionDays(runtime.db, parsed.data.auditRetentionDays, runtime.now());
      }
      if (parsed.data.internalMailRetention !== undefined) {
        setInternalMailRetention(runtime.db, parsed.data.internalMailRetention, runtime.now());
      }
    } catch (err) {
      if (err instanceof SettingValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }
    return c.json({ ok: true, ...readSettings(runtime) });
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
