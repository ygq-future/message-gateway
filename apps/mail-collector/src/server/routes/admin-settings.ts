import { z } from 'zod';
import type { Hono } from 'hono';
import { MAIL_SETTINGS_DEFAULTS, MAIL_SETTINGS_LIMITS } from '../../defaults';
import { getStoredGlobalMailProxyUrl, mailProxyUrlSchema, setGlobalMailProxyUrl } from '../proxy';
import type { MailCollectorRuntime } from '../runtime';
import {
  CollectorSettingValidationError,
  hasStoredHubInternalToken,
  resolveHubBaseUrl,
  setHubBaseUrl,
  setHubInternalToken,
} from '../settings';
import { formatIssues, readJsonBody } from './http';

const settingsPatchSchema = z.object({
  hubBaseUrl: z.string().trim().min(1).max(MAIL_SETTINGS_LIMITS.hubBaseUrlMaxLength).optional(),
  internalApiToken: z.string().max(MAIL_SETTINGS_LIMITS.internalTokenMaxLength).optional(),
  clearInternalToken: z.boolean().optional(),
  proxyUrl: z.union([mailProxyUrlSchema, z.literal(''), z.null()]).optional(),
});

function readSettings(runtime: MailCollectorRuntime) {
  const config = runtime.resolveHubConfig();
  const peer = runtime.resolvePeer('webhook-hub');
  return {
    hubBaseUrl: peer
      ? peer.url.replace(/\/+$/, '')
      : resolveHubBaseUrl(runtime.db, runtime.defaultHubBaseUrl),
    paired: Boolean(peer),
    hasCustomInternalToken: hasStoredHubInternalToken(runtime.db),
    internalApiTokenConfigured: config.token.length > 0,
    proxyUrl: getStoredGlobalMailProxyUrl(runtime.db),
  };
}

export function registerAdminSettingsRoutes(app: Hono, runtime: MailCollectorRuntime): void {
  app.get('/api/settings', (c) => c.json({ ok: true, settings: readSettings(runtime) }));

  app.patch('/api/settings', async (c) => {
    const raw = await readJsonBody(c);
    if (raw === undefined) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    const parsed = settingsPatchSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid settings payload', issues: formatIssues(parsed.error) },
        400,
      );
    }
    try {
      if (parsed.data.hubBaseUrl !== undefined) {
        setHubBaseUrl(runtime.db, parsed.data.hubBaseUrl, runtime.now());
      }
      if (parsed.data.clearInternalToken) {
        setHubInternalToken(runtime.db, null, runtime.secrets.encryptKey, runtime.now());
      }
      if (parsed.data.internalApiToken !== undefined && parsed.data.internalApiToken.trim()) {
        setHubInternalToken(
          runtime.db,
          parsed.data.internalApiToken,
          runtime.secrets.encryptKey,
          runtime.now(),
        );
      }
      if (parsed.data.proxyUrl !== undefined) {
        setGlobalMailProxyUrl(runtime.db, parsed.data.proxyUrl, runtime.now());
        runtime.scheduler.refresh();
      }
    } catch (err) {
      if (err instanceof CollectorSettingValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }
    return c.json({ ok: true, settings: readSettings(runtime) });
  });

  app.post('/api/settings/test', async (c) => {
    const config = runtime.resolveHubConfig();
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      MAIL_SETTINGS_DEFAULTS.connectivityTestTimeoutMs,
    );
    const startedMs = runtime.now();
    try {
      const response = await runtime.fetchImpl(`${config.baseUrl.replace(/\/+$/, '')}/api/health`, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
      const latencyMs = Math.max(0, runtime.now() - startedMs);
      if (!response.ok) {
        return c.json({
          ok: true,
          connected: false,
          latencyMs,
          error: `Hub responded ${response.status}`,
        });
      }
      const body: unknown = await response.json().catch(() => null);
      const service =
        body !== null && typeof body === 'object' && 'service' in body ? body.service : undefined;
      return c.json({
        ok: true,
        connected: true,
        latencyMs,
        service: typeof service === 'string' ? service : null,
        internalApiTokenConfigured: config.token.length > 0,
      });
    } catch (err) {
      return c.json({
        ok: true,
        connected: false,
        latencyMs: Math.max(0, runtime.now() - startedMs),
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      clearTimeout(timer);
    }
  });
}
