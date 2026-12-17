import { AI_DEFAULTS } from '../../ai-config';
import { AI_POLICY_DEFAULTS } from '../../ai-policy';
import {
  AI_FAILURE_RETENTION_OPTIONS,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_OFFSET,
  MAX_PAGE_SIZE,
} from '../../defaults';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  AI_FAILURE_KINDS,
  AI_FAILURE_STATUSES,
  clearAiFailures,
  deleteAiFailure,
  getAiFailureRetentionDays,
  listAiFailures,
  readAiFailure,
  recordAiFailure,
  setAiFailureRetentionDays,
} from '../audit/ai-failures';
import { probeAiModels, probeAiProvider } from '../ai/probe';
import {
  aiProxyModeSchema,
  aiProxyUrlFieldSchema,
  resolveCreateAiProviderProxy,
} from '../ai/proxy';
import { createAiProviderFetch } from '../outbound-proxy';
import { getDefaultProxyUrl, SettingValidationError } from '../settings';
import {
  BASE_URL_RE,
  beginAiProviderProbe,
  createAiProvider,
  createAiProviderSchema,
  deleteAiProvider,
  findAiProviderById,
  getAiMasterSwitch,
  getAiPolicy,
  listAiProviders,
  loadAiProviderConfig,
  recordAiProviderProbeResult,
  setAiMasterSwitch,
  setAiPolicy,
  updateAiPolicySchema,
  updateAiProvider,
  updateAiProviderSchema,
} from '../ai/providers';
import { aiNotReadyErrorMessage, getAiReadiness } from '../ai/readiness';
import type { WebhookHubRuntime } from '../runtime';

const masterSwitchSchema = z.object({ enabled: z.boolean() });

const modelListSchema = z.object({
  providerId: z.string().trim().min(1).optional(),
  baseUrl: z
    .string()
    .trim()
    .max(2048)
    .regex(BASE_URL_RE, 'Base URL must be an http(s) URL')
    .optional(),
  apiKey: z.string().trim().max(4096).optional(),
  proxyMode: aiProxyModeSchema.optional(),
  proxyUrl: aiProxyUrlFieldSchema.optional(),
});

const failureQuerySchema = z.object({
  query: z.string().trim().max(256).optional(),
  providerId: z.string().trim().min(1).max(128).optional(),
  kind: z.enum(AI_FAILURE_KINDS).optional(),
  status: z.enum(AI_FAILURE_STATUSES).optional(),
  eventId: z.string().trim().min(1).max(128).optional(),
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  offset: z.coerce.number().int().min(0).max(MAX_PAGE_OFFSET).default(0),
});

const failureRetentionSchema = z.object({ retentionDays: z.number().int() });

const batchTestSchema = z.object({
  providerIds: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
});

function formatIssues(error: z.ZodError) {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
}

export function registerAdminAiRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/ai/readiness', (c) => {
    return c.json({ ok: true, readiness: getAiReadiness(runtime.db) });
  });

  app.get('/api/ai/settings', (c) => {
    return c.json({
      ok: true,
      enabled: getAiMasterSwitch(runtime.db),
      probeTimeoutMs: AI_DEFAULTS.probeTimeoutMs,
      readiness: getAiReadiness(runtime.db),
    });
  });

  app.put('/api/ai/settings', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = masterSwitchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid AI settings payload', issues: formatIssues(parsed.error) },
        400,
      );
    }
    if (parsed.data.enabled) {
      const readiness = getAiReadiness(runtime.db);
      if (!readiness.canEnableMaster) {
        return c.json(
          {
            ok: false,
            code: 'ai_not_ready',
            reason: readiness.reason,
            error: aiNotReadyErrorMessage(readiness),
            readiness,
          },
          409,
        );
      }
    }
    setAiMasterSwitch(runtime.db, parsed.data.enabled, runtime.now());
    const readiness = getAiReadiness(runtime.db);
    return c.json({ ok: true, enabled: parsed.data.enabled, readiness });
  });

  app.get('/api/ai/policy', (c) => {
    return c.json({ ok: true, policy: getAiPolicy(runtime.db), defaults: AI_POLICY_DEFAULTS });
  });

  app.put('/api/ai/policy', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = updateAiPolicySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid AI policy payload', issues: formatIssues(parsed.error) },
        400,
      );
    }
    const currentPolicy = getAiPolicy(runtime.db);
    const promptChanged =
      (parsed.data.urgency !== undefined && parsed.data.urgency !== currentPolicy.urgency) ||
      (parsed.data.notification !== undefined &&
        parsed.data.notification !== currentPolicy.notification) ||
      (parsed.data.classification !== undefined &&
        parsed.data.classification !== currentPolicy.classification) ||
      (parsed.data.summary !== undefined && parsed.data.summary !== currentPolicy.summary) ||
      (parsed.data.extra !== undefined && parsed.data.extra !== currentPolicy.extra);
    if (promptChanged) {
      const readiness = getAiReadiness(runtime.db);
      if (!readiness.ready) {
        return c.json(
          {
            ok: false,
            code: 'ai_not_ready',
            reason: readiness.reason,
            error: aiNotReadyErrorMessage(readiness),
            readiness,
          },
          409,
        );
      }
    }
    const policy = setAiPolicy(runtime.db, parsed.data, runtime.now());
    return c.json({ ok: true, policy, defaults: AI_POLICY_DEFAULTS });
  });

  app.get('/api/ai/providers', (c) => {
    return c.json({
      ok: true,
      providers: listAiProviders(runtime.db),
      readiness: getAiReadiness(runtime.db),
    });
  });

  app.post('/api/ai/models', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = modelListSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid model list payload',
          issues: formatIssues(parsed.error),
        },
        400,
      );
    }

    let baseUrl = parsed.data.baseUrl;
    let apiKey = parsed.data.apiKey;
    let proxyMode = parsed.data.proxyMode;
    let proxyUrl = parsed.data.proxyUrl;
    if (parsed.data.providerId) {
      const provider = loadAiProviderConfig(
        runtime.db,
        parsed.data.providerId,
        runtime.secrets.encryptKey,
      );
      if (!provider) return c.json({ ok: false, error: 'AI provider not found' }, 404);
      baseUrl = parsed.data.baseUrl ?? provider.baseUrl;
      apiKey = parsed.data.apiKey || provider.apiKey;
      proxyMode ??=
        (provider.proxyMode as 'inherit' | 'direct' | 'custom' | undefined) ?? 'inherit';
      proxyUrl ??= provider.proxyUrl;
    }
    if (!baseUrl) {
      return c.json({ ok: false, error: 'baseUrl or providerId is required' }, 400);
    }
    const proxy = resolveCreateAiProviderProxy(proxyMode, proxyUrl);
    if (!proxy.ok) {
      return c.json({ ok: false, error: proxy.error }, 400);
    }

    const result = await probeAiModels({
      baseUrl,
      ...(apiKey ? { apiKey } : {}),
      fetchImpl: createAiProviderFetch({
        fetchImpl: runtime.fetchImpl,
        proxyMode: proxy.proxyMode,
        proxyUrl: proxy.proxyUrl,
        resolveGlobalProxyUrl: () => getDefaultProxyUrl(runtime.db),
      }),
      now: runtime.now,
    });
    return c.json(result);
  });

  app.post('/api/ai/providers', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = createAiProviderSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid AI provider payload', issues: formatIssues(parsed.error) },
        400,
      );
    }
    try {
      const provider = createAiProvider(
        runtime.db,
        parsed.data,
        runtime.secrets.encryptKey,
        runtime.now(),
      );
      return c.json({ ok: true, provider }, 201);
    } catch (err) {
      if (err instanceof SettingValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }
  });

  app.patch('/api/ai/providers/:id', async (c) => {
    const id = c.req.param('id');
    if (!findAiProviderById(runtime.db, id)) {
      return c.json({ ok: false, error: 'AI provider not found' }, 404);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = updateAiProviderSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid AI provider payload', issues: formatIssues(parsed.error) },
        400,
      );
    }

    try {
      const updated = updateAiProvider(
        runtime.db,
        id,
        parsed.data,
        runtime.secrets.encryptKey,
        runtime.now(),
      );
      if (!updated) return c.json({ ok: false, error: 'AI provider not found' }, 404);
      return c.json({ ok: true, provider: updated });
    } catch (err) {
      if (err instanceof SettingValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }
  });

  app.delete('/api/ai/providers/:id', (c) => {
    const deleted = deleteAiProvider(runtime.db, c.req.param('id'));
    if (!deleted) return c.json({ ok: false, error: 'AI provider not found' }, 404);
    return c.json({ ok: true });
  });

  app.post('/api/ai/providers/:id/test', async (c) => {
    const id = c.req.param('id');
    const provider = loadAiProviderConfig(runtime.db, id, runtime.secrets.encryptKey);
    if (!provider) return c.json({ ok: false, error: 'AI provider not found' }, 404);
    const probeToken = beginAiProviderProbe(runtime.db, id);
    if (!probeToken) return c.json({ ok: false, error: 'AI provider not found' }, 404);

    const result = await probeAiProvider(provider, {
      fetchImpl: createAiProviderFetch({
        fetchImpl: runtime.fetchImpl,
        proxyMode: provider.proxyMode,
        proxyUrl: provider.proxyUrl,
        resolveGlobalProxyUrl: () => getDefaultProxyUrl(runtime.db),
      }),
      now: runtime.now,
      onFailure: (failure) => {
        try {
          recordAiFailure(runtime.db, {
            kind: 'probe',
            status: failure.status,
            provider: { id: provider.id, name: provider.name, model: provider.model },
            ...(failure.rawResponse ? { httpStatus: failure.rawResponse.status } : {}),
            latencyMs: failure.latencyMs,
            error: failure.error,
            systemPrompt: failure.systemPrompt,
            userMessage: failure.userMessage,
            ...(failure.rawResponse ? { rawResponse: failure.rawResponse.body } : {}),
            providerApiKey: provider.apiKey,
            encryptKey: runtime.secrets.encryptKey,
            nowMs: runtime.now(),
          });
        } catch (err) {
          runtime.logger.warn('ai', 'Unable to store AI probe failure', {
            providerId: provider.id,
            code: err instanceof Error ? err.name : 'storage error',
          });
        }
      },
    });
    const recorded = recordAiProviderProbeResult(runtime.db, id, {
      probeSeq: probeToken.probeSeq,
      configVersion: probeToken.configVersion,
      status: result.status,
      ...(result.error ? { error: result.error } : {}),
      latencyMs: result.latencyMs,
      testedAtMs: runtime.now(),
    });
    return c.json({
      ...result,
      stale: !recorded.applied,
      provider: findAiProviderById(runtime.db, id),
      readiness: getAiReadiness(runtime.db),
    });
  });

  app.post('/api/ai/providers/test-all', async (c) => {
    let rawBody: unknown = {};
    const rawText = await c.req.text();
    if (rawText.trim().length > 0) {
      try {
        rawBody = JSON.parse(rawText);
      } catch {
        return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
      }
    }
    const parsed = batchTestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid batch test payload', issues: formatIssues(parsed.error) },
        400,
      );
    }
    const allProviders = listAiProviders(runtime.db);
    const targetIds = parsed.data.providerIds
      ? allProviders
          .filter((item) => parsed.data.providerIds?.includes(item.id))
          .map((item) => item.id)
      : allProviders.filter((item) => item.enabled).map((item) => item.id);

    const results = [];
    for (const id of targetIds) {
      const provider = loadAiProviderConfig(runtime.db, id, runtime.secrets.encryptKey);
      const probeToken = provider ? beginAiProviderProbe(runtime.db, id) : undefined;
      if (!provider || !probeToken) continue;
      const result = await probeAiProvider(provider, {
        fetchImpl: createAiProviderFetch({
          fetchImpl: runtime.fetchImpl,
          proxyMode: provider.proxyMode,
          proxyUrl: provider.proxyUrl,
          resolveGlobalProxyUrl: () => getDefaultProxyUrl(runtime.db),
        }),
        now: runtime.now,
        onFailure: (failure) => {
          try {
            recordAiFailure(runtime.db, {
              kind: 'probe',
              status: failure.status,
              provider: { id: provider.id, name: provider.name, model: provider.model },
              ...(failure.rawResponse ? { httpStatus: failure.rawResponse.status } : {}),
              latencyMs: failure.latencyMs,
              error: failure.error,
              systemPrompt: failure.systemPrompt,
              userMessage: failure.userMessage,
              ...(failure.rawResponse ? { rawResponse: failure.rawResponse.body } : {}),
              providerApiKey: provider.apiKey,
              encryptKey: runtime.secrets.encryptKey,
              nowMs: runtime.now(),
            });
          } catch (err) {
            runtime.logger.warn('ai', 'Unable to store AI probe failure', {
              providerId: provider.id,
              code: err instanceof Error ? err.name : 'storage error',
            });
          }
        },
      });
      const recorded = recordAiProviderProbeResult(runtime.db, id, {
        probeSeq: probeToken.probeSeq,
        configVersion: probeToken.configVersion,
        status: result.status,
        ...(result.error ? { error: result.error } : {}),
        latencyMs: result.latencyMs,
        testedAtMs: runtime.now(),
      });
      results.push({ id, name: provider.name, ...result, stale: !recorded.applied });
    }
    return c.json({
      ok: true,
      results,
      providers: listAiProviders(runtime.db),
      readiness: getAiReadiness(runtime.db),
    });
  });

  app.get('/api/ai/failures/settings', (c) => {
    return c.json({
      ok: true,
      retentionDays: getAiFailureRetentionDays(runtime.db),
      options: AI_FAILURE_RETENTION_OPTIONS,
    });
  });

  app.put('/api/ai/failures/settings', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = failureRetentionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid AI failure history payload',
          issues: formatIssues(parsed.error),
        },
        400,
      );
    }
    try {
      const retentionDays = setAiFailureRetentionDays(
        runtime.db,
        parsed.data.retentionDays,
        runtime.now(),
      );
      return c.json({ ok: true, retentionDays, options: AI_FAILURE_RETENTION_OPTIONS });
    } catch (err) {
      return c.json({ ok: false, error: (err as Error).message }, 400);
    }
  });

  app.get('/api/ai/failures', (c) => {
    const parsed = failureQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid AI failure history query',
          issues: formatIssues(parsed.error),
        },
        400,
      );
    }
    const { limit, offset, ...filter } = parsed.data;
    const { items, total } = listAiFailures(runtime.db, { ...filter, limit, offset });
    return c.json({ ok: true, items, total, limit, offset });
  });

  app.get('/api/ai/failures/:id', (c) => {
    let failure;
    try {
      failure = readAiFailure(runtime.db, c.req.param('id'), runtime.secrets.encryptKey);
    } catch {
      return c.json({ ok: false, error: 'AI failure record could not be decrypted' }, 500);
    }
    if (!failure) return c.json({ ok: false, error: 'AI failure record not found' }, 404);
    return c.json({ ok: true, failure });
  });

  app.delete('/api/ai/failures/:id', (c) => {
    const deleted = deleteAiFailure(runtime.db, c.req.param('id'));
    if (deleted === 0) return c.json({ ok: false, error: 'AI failure record not found' }, 404);
    return c.json({ ok: true, deleted });
  });

  app.delete('/api/ai/failures', (c) => {
    const deleted = clearAiFailures(runtime.db);
    return c.json({ ok: true, deleted });
  });
}
