import { AI_DEFAULTS } from '@mg/shared/contracts';
import { AI_POLICY_DEFAULTS } from '@mg/shared/contracts';
import {
  AI_FAILURE_RETENTION_OPTIONS,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_OFFSET,
  MAX_PAGE_SIZE,
  PROXY_UNAVAILABLE_CODE,
} from '@mg/shared/contracts';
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
import { formatZodIssues, preserveRedactedProxyUrl, readJsonBody } from '@mg/shared';
import { proxyModeSchema, proxyUrlFieldSchema, resolveCreateProxy } from '@mg/shared/proxy';
import { createAiProviderFetch } from '../outbound-proxy';
import { checkEffectiveProxy, PROXY_UNAVAILABLE_MESSAGE } from '../proxy-monitor';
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
  proxyMode: proxyModeSchema.optional(),
  proxyUrl: proxyUrlFieldSchema.optional(),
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
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = masterSwitchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid AI settings payload', issues: formatZodIssues(parsed.error) },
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
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = updateAiPolicySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid AI policy payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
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
    const policy = setAiPolicy(runtime.db, parsed.data, runtime.now());
    return c.json({ ok: true, policy, defaults: AI_POLICY_DEFAULTS });
  });

  app.get('/api/ai/providers', (c) => {
    return c.json({
      ok: true,
      providers: listAiProviders(runtime.db, runtime.secrets.encryptKey),
      readiness: getAiReadiness(runtime.db),
    });
  });

  app.post('/api/ai/models', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = modelListSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid model list payload',
          issues: formatZodIssues(parsed.error),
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
    const proxy = resolveCreateProxy(proxyMode, proxyUrl);
    if (!proxy.ok) {
      return c.json({ ok: false, error: proxy.error }, 400);
    }

    if (runtime.proxyMonitor) {
      const proxyCheck = await checkEffectiveProxy({
        proxyMode: proxy.proxyMode,
        customProxyUrl: proxy.proxyUrl,
        globalProxyUrl: getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey),
        monitor: runtime.proxyMonitor,
      });
      if (!proxyCheck.ok) {
        return c.json({
          ok: false,
          models: [],
          code: PROXY_UNAVAILABLE_CODE,
          status: 'request_error' as const,
          latencyMs: proxyCheck.latencyMs,
          error: PROXY_UNAVAILABLE_MESSAGE,
          proxyError: proxyCheck.error,
        });
      }
    }

    const result = await probeAiModels({
      baseUrl,
      ...(apiKey ? { apiKey } : {}),
      fetchImpl: createAiProviderFetch({
        fetchImpl: runtime.fetchImpl,
        proxyMode: proxy.proxyMode,
        proxyUrl: proxy.proxyUrl,
        resolveGlobalProxyUrl: () => getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey),
      }),
      now: runtime.now,
    });
    return c.json(result);
  });

  app.post('/api/ai/providers', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = createAiProviderSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid AI provider payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    if (runtime.proxyMonitor && parsed.data.proxyMode === 'custom' && parsed.data.proxyUrl) {
      const check = await runtime.proxyMonitor.checkUrl(parsed.data.proxyUrl, {
        immediateFailure: true,
        suppressAlerts: true,
      });
      if (!check.ok) {
        return c.json(
          {
            ok: false,
            code: PROXY_UNAVAILABLE_CODE,
            error: `自定义代理不可用，无法添加：${check.error ?? '连接失败'}`,
            proxyError: check.error,
          },
          400,
        );
      }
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
    if (!findAiProviderById(runtime.db, id, runtime.secrets.encryptKey)) {
      return c.json({ ok: false, error: 'AI provider not found' }, 404);
    }

    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = updateAiProviderSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid AI provider payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }

    const existingProvider = loadAiProviderConfig(runtime.db, id, runtime.secrets.encryptKey);
    const touchesProxy = parsed.data.proxyMode !== undefined || parsed.data.proxyUrl !== undefined;
    const enabling = parsed.data.enabled === true;
    if (runtime.proxyMonitor && existingProvider && (touchesProxy || enabling)) {
      const existingMode = existingProvider.proxyMode ?? 'inherit';
      const targetMode = parsed.data.proxyMode ?? existingMode;
      const targetUrl =
        parsed.data.proxyUrl !== undefined
          ? preserveRedactedProxyUrl(parsed.data.proxyUrl, existingProvider.proxyUrl)
          : existingProvider.proxyUrl;
      const proxyChanged = targetMode !== existingMode || targetUrl !== existingProvider.proxyUrl;
      const newlyEnabling = enabling && !existingProvider.enabled;
      if (targetMode === 'custom' && targetUrl && (proxyChanged || newlyEnabling)) {
        const proxyCheck = await checkEffectiveProxy({
          proxyMode: 'custom',
          customProxyUrl: targetUrl,
          globalProxyUrl: null,
          monitor: runtime.proxyMonitor,
          maxAgeMs: 0,
        });
        if (!proxyCheck.ok) {
          return c.json(
            {
              ok: false,
              code: PROXY_UNAVAILABLE_CODE,
              error: `自定义代理不可用，无法保存：${proxyCheck.error}`,
              proxyError: proxyCheck.error,
            },
            400,
          );
        }
      }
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

    if (runtime.proxyMonitor) {
      const proxyCheck = await checkEffectiveProxy({
        proxyMode: provider.proxyMode,
        customProxyUrl: provider.proxyUrl,
        globalProxyUrl: getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey),
        monitor: runtime.proxyMonitor,
      });
      if (!proxyCheck.ok) {
        const errorText = `${PROXY_UNAVAILABLE_MESSAGE} (${proxyCheck.error})`;
        try {
          recordAiFailure(runtime.db, {
            kind: 'probe',
            status: 'request_error',
            provider: { id: provider.id, name: provider.name, model: provider.model },
            latencyMs: proxyCheck.latencyMs,
            error: errorText,
            systemPrompt: '',
            userMessage: 'proxy-health-precheck',
            providerApiKey: provider.apiKey,
            encryptKey: runtime.secrets.encryptKey,
            nowMs: runtime.now(),
          });
        } catch (err) {
          runtime.logger.warn('ai', 'Unable to store AI proxy precheck failure', {
            providerId: provider.id,
            code: err instanceof Error ? err.name : 'storage error',
          });
        }
        const recorded = recordAiProviderProbeResult(runtime.db, id, {
          probeSeq: probeToken.probeSeq,
          configVersion: probeToken.configVersion,
          status: 'request_error',
          error: errorText,
          latencyMs: proxyCheck.latencyMs,
          testedAtMs: runtime.now(),
        });
        return c.json({
          ok: false,
          code: PROXY_UNAVAILABLE_CODE,
          status: 'request_error' as const,
          latencyMs: proxyCheck.latencyMs,
          error: PROXY_UNAVAILABLE_MESSAGE,
          proxyError: proxyCheck.error,
          stale: !recorded.applied,
          provider: findAiProviderById(runtime.db, id, runtime.secrets.encryptKey),
          readiness: getAiReadiness(runtime.db),
        });
      }
    }

    const result = await probeAiProvider(provider, {
      fetchImpl: createAiProviderFetch({
        fetchImpl: runtime.fetchImpl,
        proxyMode: provider.proxyMode,
        proxyUrl: provider.proxyUrl,
        resolveGlobalProxyUrl: () => getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey),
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
      provider: findAiProviderById(runtime.db, id, runtime.secrets.encryptKey),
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
        { ok: false, error: 'Invalid batch test payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    const allProviders = listAiProviders(runtime.db, runtime.secrets.encryptKey);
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
      const proxyCheck = await checkEffectiveProxy({
        proxyMode: provider.proxyMode,
        customProxyUrl: provider.proxyUrl,
        globalProxyUrl: getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey),
        monitor: runtime.proxyMonitor,
      });
      if (!proxyCheck.ok) {
        const errorText = `${PROXY_UNAVAILABLE_MESSAGE} (${proxyCheck.error})`;
        const recorded = recordAiProviderProbeResult(runtime.db, id, {
          probeSeq: probeToken.probeSeq,
          configVersion: probeToken.configVersion,
          status: 'request_error',
          error: errorText,
          latencyMs: proxyCheck.latencyMs,
          testedAtMs: runtime.now(),
        });
        results.push({
          id,
          name: provider.name,
          ok: false,
          code: PROXY_UNAVAILABLE_CODE,
          status: 'request_error' as const,
          latencyMs: proxyCheck.latencyMs,
          error: PROXY_UNAVAILABLE_MESSAGE,
          proxyError: proxyCheck.error,
          stale: !recorded.applied,
        });
        continue;
      }
      const result = await probeAiProvider(provider, {
        fetchImpl: createAiProviderFetch({
          fetchImpl: runtime.fetchImpl,
          proxyMode: provider.proxyMode,
          proxyUrl: provider.proxyUrl,
          resolveGlobalProxyUrl: () => getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey),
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
      providers: listAiProviders(runtime.db, runtime.secrets.encryptKey),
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
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = failureRetentionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid AI failure history payload',
          issues: formatZodIssues(parsed.error),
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
          issues: formatZodIssues(parsed.error),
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
