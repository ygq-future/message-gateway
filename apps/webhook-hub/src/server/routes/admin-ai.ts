import type { Hono } from 'hono';
import { z } from 'zod';
import { extractJsonObject } from '../ai/parsing';
import { requestChatCompletion, requestModelList } from '../ai/openai-client';
import {
  BASE_URL_RE,
  DEFAULT_AI_TIMEOUT_MS,
  createAiProvider,
  createAiProviderSchema,
  deleteAiProvider,
  findAiProviderById,
  getAiMasterSwitch,
  listAiProviders,
  loadAiProviderConfig,
  setAiMasterSwitch,
  updateAiProvider,
  updateAiProviderSchema,
} from '../ai/providers';
import { classifyAiError } from '../ai/types';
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

const connectionTestMessages = [
  { role: 'system' as const, content: 'Respond with a single JSON object and no prose.' },
  { role: 'user' as const, content: '{"probe":"ok","reply":"pong"}' },
];

function formatIssues(error: z.ZodError) {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
}

export function registerAdminAiRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/ai/settings', (c) => {
    return c.json({ ok: true, enabled: getAiMasterSwitch(runtime.db) });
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
    let timeoutMs = DEFAULT_AI_TIMEOUT_MS;
    if (parsed.data.providerId) {
      const provider = loadAiProviderConfig(
        runtime.db,
        parsed.data.providerId,
        runtime.secrets.encryptKey,
      );
      if (!provider) return c.json({ ok: false, error: 'AI provider not found' }, 404);
      baseUrl = parsed.data.baseUrl ?? provider.baseUrl;
      apiKey = parsed.data.apiKey || provider.apiKey;
      timeoutMs = provider.timeoutMs;
    }
    if (!baseUrl) {
      return c.json({ ok: false, error: 'baseUrl or providerId is required' }, 400);
    }

    const startedAt = runtime.now();
    try {
      const models = await requestModelList({
        baseUrl,
        ...(apiKey ? { apiKey } : {}),
        timeoutMs,
        fetchImpl: runtime.outboundFetch,
      });
      return c.json({ ok: true, models, latencyMs: runtime.now() - startedAt });
    } catch (err) {
      return c.json({
        ok: false,
        models: [],
        status: classifyAiError(err),
        latencyMs: runtime.now() - startedAt,
        error: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
      });
    }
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

    const startedAt = runtime.now();
    try {
      const content = await requestChatCompletion({
        provider,
        fetchImpl: runtime.outboundFetch,
        messages: connectionTestMessages,
      });
      extractJsonObject(content);
      return c.json({
        ok: true,
        status: 'ok',
        latencyMs: runtime.now() - startedAt,
      });
    } catch (err) {
      return c.json({
        ok: false,
        status: classifyAiError(err),
        latencyMs: runtime.now() - startedAt,
        error: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
      });
    }
  });
}
