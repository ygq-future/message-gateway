import type { Hono } from 'hono';
import {
  PROXY_URL_MAX_LENGTH,
  parseJsonBody,
  mailDedupSettingsSchema,
  preserveRedactedProxyUrl,
  redactProxyCredentials,
} from '@mg/shared';
import { PROXY_UNAVAILABLE_CODE } from '@mg/shared/contracts';
import { mailDedupSummary, saveMailDedup, clearMailDedup } from '../ingress/mail-dedup';
import {
  getDefaultProxyUrl,
  getMessageRetentionDays,
  normalizeProxyUrl,
  setDefaultProxyUrl,
  setMessageRetentionDays,
  SettingValidationError,
} from '../settings';
import { z } from 'zod';
import type { WebhookHubRuntime } from '../runtime';

const updateSettingsSchema = z
  .object({
    defaultProxyUrl: z.union([z.string().trim().max(PROXY_URL_MAX_LENGTH), z.null()]).optional(),
    messageRetentionDays: z.number().int().optional(),
  })
  .refine(
    (value) => value.defaultProxyUrl !== undefined || value.messageRetentionDays !== undefined,
    {
      error: 'Provide defaultProxyUrl and/or messageRetentionDays',
    },
  );

function readSettings(runtime: WebhookHubRuntime) {
  const rawProxy = getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey);
  return {
    defaultProxyUrl: rawProxy ? redactProxyCredentials(rawProxy) : null,
    messageRetentionDays: getMessageRetentionDays(runtime.db),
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
    const result = await parseJsonBody(
      c,
      mailDedupSettingsSchema,
      'Invalid mail deduplication settings',
    );
    if (!result.ok) return result.response;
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
    const parsed = await parseJsonBody(c, updateSettingsSchema, 'Invalid settings payload');
    if (!parsed.ok) return parsed.response;
    try {
      if (parsed.data.defaultProxyUrl !== undefined) {
        const previous = getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey);
        const rawCandidate =
          preserveRedactedProxyUrl(parsed.data.defaultProxyUrl, previous) ?? null;
        const nextCandidate =
          rawCandidate === null || rawCandidate.trim().length === 0
            ? null
            : normalizeProxyUrl(rawCandidate);
        if (nextCandidate !== previous) {
          if (nextCandidate && runtime.proxyMonitor) {
            const check = await runtime.proxyMonitor.checkUrl(nextCandidate, {
              immediateFailure: true,
              suppressAlerts: true,
            });
            if (!check.ok) {
              return c.json(
                {
                  ok: false,
                  code: PROXY_UNAVAILABLE_CODE,
                  error: `代理不可用，无法保存：${check.error ?? '连接失败'}`,
                  proxyError: check.error,
                },
                400,
              );
            }
          }
          const saved = setDefaultProxyUrl(
            runtime.db,
            nextCandidate,
            runtime.now(),
            runtime.secrets.encryptKey,
          );
          if (previous !== saved) onProxyChanged?.();
        } else if (nextCandidate === null) {
          setDefaultProxyUrl(runtime.db, null, runtime.now(), runtime.secrets.encryptKey);
        }
      }
      if (parsed.data.messageRetentionDays !== undefined) {
        setMessageRetentionDays(runtime.db, parsed.data.messageRetentionDays, runtime.now());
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
