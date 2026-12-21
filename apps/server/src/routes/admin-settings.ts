import type { Hono } from 'hono';
import {
  PROXY_URL_MAX_LENGTH,
  formatZodIssues,
  mailDedupSettingsSchema,
  preserveRedactedProxyUrl,
  readJsonBody,
  redactProxyCredentials,
} from '@mg/shared';
import { INTERNAL_MAIL_RETENTION_DAYS_MAX } from '@mg/shared/contracts';
import { mailDedupSummary, saveMailDedup, clearMailDedup } from '../ingress/mail-dedup';
import {
  getAuditRetentionDays,
  getDefaultProxyUrl,
  getInternalMailRetention,
  setAuditRetentionDays,
  setDefaultProxyUrl,
  setInternalMailRetention,
  SettingValidationError,
} from '../settings';
import { z } from 'zod';
import type { WebhookHubRuntime } from '../runtime';

const internalMailRetentionSchema = z.object({
  retainRawPayload: z.boolean(),
  rawRetentionDays: z.number().int().min(1).max(INTERNAL_MAIL_RETENTION_DAYS_MAX),
});

const updateSettingsSchema = z
  .object({
    defaultProxyUrl: z.union([z.string().trim().max(PROXY_URL_MAX_LENGTH), z.null()]).optional(),
    auditRetentionDays: z.number().int().optional(),
    internalMailRetention: internalMailRetentionSchema.optional(),
  })
  .refine(
    (value) =>
      value.defaultProxyUrl !== undefined ||
      value.auditRetentionDays !== undefined ||
      value.internalMailRetention !== undefined,
    {
      error: 'Provide defaultProxyUrl, auditRetentionDays and/or internalMailRetention',
    },
  );

function readSettings(runtime: WebhookHubRuntime) {
  const rawProxy = getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey);
  return {
    defaultProxyUrl: rawProxy ? redactProxyCredentials(rawProxy) : null,
    auditRetentionDays: getAuditRetentionDays(runtime.db),
    internalMailRetention: getInternalMailRetention(runtime.db),
  };
}

export function registerAdminSettingsRoutes(
  app: Hono,
  runtime: WebhookHubRuntime,
  onProxyChanged?: () => void,
): void {
  const summary = () => mailDedupSummary(runtime.db, runtime.now());
  app.get('/api/settings/mail-dedup', (c) => c.json(summary()));
  app.put('/api/settings/mail-dedup', async (c) => {
    const raw = await readJsonBody(c);
    if (raw === undefined) {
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
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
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
        const previous = getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey);
        const nextCandidate =
          preserveRedactedProxyUrl(parsed.data.defaultProxyUrl, previous) ?? null;
        const saved = setDefaultProxyUrl(
          runtime.db,
          nextCandidate,
          runtime.now(),
          runtime.secrets.encryptKey,
        );
        if (previous !== saved) onProxyChanged?.();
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
}
