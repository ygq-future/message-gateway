import { AI_DEFAULTS } from '../../ai-config';
import { AI_POLICY_DEFAULTS } from '../../ai-policy';
import type { Hono } from 'hono';
import { z } from 'zod';
import { probeAiModels, probeAiProvider } from '../ai/probe';
import {
  BASE_URL_RE,
  createAiProvider,
  createAiProviderSchema,
  deleteAiProvider,
  findAiProviderById,
  getAiMasterSwitch,
  getAiPolicy,
  listAiProviders,
  loadAiProviderConfig,
  setAiMasterSwitch,
  setAiPolicy,
  updateAiPolicySchema,
  updateAiProvider,
  updateAiProviderSchema,
} from '../ai/providers';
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
});

function formatIssues(error: z.ZodError) {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
}

export function registerAdminAiRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/ai/settings', (c) => {
    return c.json({
      ok: true,
      enabled: getAiMasterSwitch(runtime.db),
      probeTimeoutMs: AI_DEFAULTS.probeTimeoutMs,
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
    setAiMasterSwitch(runtime.db, parsed.data.enabled, runtime.now());
    return c.json({ ok: true, enabled: parsed.data.enabled });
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
    const policy = setAiPolicy(runtime.db, parsed.data, runtime.now());
    return c.json({ ok: true, policy, defaults: AI_POLICY_DEFAULTS });
  });

  app.get('/api/ai/providers', (c) => {
    return c.json({ ok: true, providers: listAiProviders(runtime.db) });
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
    if (parsed.data.providerId) {
      const provider = loadAiProviderConfig(
        runtime.db,
        parsed.data.providerId,
        runtime.secrets.encryptKey,
      );
      if (!provider) return c.json({ ok: false, error: 'AI provider not found' }, 404);
      baseUrl = parsed.data.baseUrl ?? provider.baseUrl;
      apiKey = parsed.data.apiKey || provider.apiKey;
    }
    if (!baseUrl) {
      return c.json({ ok: false, error: 'baseUrl or providerId is required' }, 400);
    }

    const result = await probeAiModels({
      baseUrl,
      ...(apiKey ? { apiKey } : {}),
      fetchImpl: runtime.outboundFetch,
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
    const provider = createAiProvider(
      runtime.db,
      parsed.data,
      runtime.secrets.encryptKey,
      runtime.now(),
    );
    return c.json({ ok: true, provider }, 201);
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

    const updated = updateAiProvider(
      runtime.db,
      id,
      parsed.data,
      runtime.secrets.encryptKey,
      runtime.now(),
    );
    if (!updated) return c.json({ ok: false, error: 'AI provider not found' }, 404);
    return c.json({ ok: true, provider: updated });
  });

  app.delete('/api/ai/providers/:id', (c) => {
    const deleted = deleteAiProvider(runtime.db, c.req.param('id'));
    if (!deleted) return c.json({ ok: false, error: 'AI provider not found' }, 404);
    return c.json({ ok: true });
  });

  app.post('/api/ai/providers/:id/test', async (c) => {
    const provider = loadAiProviderConfig(
      runtime.db,
      c.req.param('id'),
      runtime.secrets.encryptKey,
    );
    if (!provider) return c.json({ ok: false, error: 'AI provider not found' }, 404);

    const result = await probeAiProvider(provider, {
      fetchImpl: runtime.outboundFetch,
      now: runtime.now,
    });
    return c.json(result);
  });
}
