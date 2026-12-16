import { randomUUID } from 'node:crypto';
import { pushFormatSchema, pushProviderTypeSchema } from '@mg/shared';
import { DEFAULT_PUSH } from '@mg/shared/defaults';
import { eq } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { BINDING_DEFAULTS, PAYLOAD_LIMITS, TEST_PUSH_DEFAULTS } from '../../defaults';
import { providerAccounts, readGatewaySettings } from '../db';
import { translateProviderError } from '../diagnostics';
import {
  providerProxyModeSchema,
  providerProxyUrlFieldSchema,
  providerTargetTypeSchema,
  resolveCreateProviderProxy,
  resolveProviderProxyPatch,
  resolveProviderProxyUrl,
  type ProviderConfigObject,
  type ProviderProxyMode,
  type ProviderProxyResolution,
  type ProviderSecretObject,
} from '../providers';
import type { ChatGatewayRuntime } from '../runtime';

const verifyDraftProviderSchema = z.object({
  providerAccountId: z.string().trim().min(1).optional(),
  providerType: pushProviderTypeSchema.optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  secret: z.record(z.string(), z.unknown()).optional(),
  proxyMode: providerProxyModeSchema.optional(),
  proxyUrl: providerProxyUrlFieldSchema.optional(),
});

const verifyAccountOverrideSchema = z.object({
  config: z.record(z.string(), z.unknown()).optional(),
  secret: z.record(z.string(), z.unknown()).optional(),
  proxyMode: providerProxyModeSchema.optional(),
  proxyUrl: providerProxyUrlFieldSchema.optional(),
});

const createBindingSessionSchema = z.object({
  providerAccountId: z.string().trim().min(1, 'providerAccountId is required'),
  ttlSeconds: z
    .number()
    .int()
    .min(Math.ceil(BINDING_DEFAULTS.minTtlMs / 1000))
    .max(Math.floor(BINDING_DEFAULTS.maxTtlMs / 1000))
    .optional(),
});

const testPushSchema = z.object({
  targetType: providerTargetTypeSchema,
  targetId: z.string().trim().min(1, 'targetId is required').max(PAYLOAD_LIMITS.targetIdChars),
  title: z.string().trim().max(PAYLOAD_LIMITS.testTitleChars).optional(),
  content: z.string().trim().min(1).max(PAYLOAD_LIMITS.testContentChars).optional(),
  format: pushFormatSchema.default(DEFAULT_PUSH.format),
});

function formatZodIssues(err: z.ZodError) {
  return err.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
}

async function readOptionalJsonBody(
  c: Context,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false }> {
  const raw = await c.req.text();
  if (raw.trim().length === 0) {
    return { ok: true, data: {} };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

export function registerAdminBindingRoutes(app: Hono, runtime: ChatGatewayRuntime): void {
  const runCredentialVerification = async (
    c: Context,
    params: {
      providerAccountId?: string;
      providerType?: z.infer<typeof pushProviderTypeSchema>;
      config?: Record<string, unknown>;
      secret?: Record<string, unknown>;
      proxyMode?: ProviderProxyMode;
      proxyUrl?: string | null;
    },
  ) => {
    const settings = readGatewaySettings(runtime.db);
    let providerType: z.infer<typeof pushProviderTypeSchema>;
    let validatedConfig: ProviderConfigObject;
    let validatedSecret: ProviderSecretObject;
    let proxySelection: ProviderProxyResolution;

    if (params.providerAccountId) {
      const existing = runtime.db.db
        .select()
        .from(providerAccounts)
        .where(eq(providerAccounts.id, params.providerAccountId))
        .get();
      if (!existing) {
        return c.json({ ok: false, error: 'Provider account not found' }, 404);
      }

      const decoded = runtime.providers.decodeAccountRow(existing, runtime.secrets.encryptKey);
      providerType = decoded.providerType;
      const provider = runtime.providers.get(providerType);

      try {
        validatedConfig = params.config
          ? provider.parseConfig({ ...decoded.config, ...params.config })
          : decoded.config;
        const updatedSecret = params.secret
          ? provider.parseOptionalSecretUpdate(params.secret)
          : undefined;
        validatedSecret = updatedSecret ?? decoded.secret;
      } catch (err) {
        if (err instanceof z.ZodError) {
          return c.json(
            {
              ok: false,
              error: 'Invalid provider configuration or credentials',
              issues: formatZodIssues(err),
            },
            400,
          );
        }
        throw err;
      }

      proxySelection = resolveProviderProxyPatch(decoded, {
        ...(params.proxyMode !== undefined ? { proxyMode: params.proxyMode } : {}),
        ...(params.proxyUrl !== undefined ? { proxyUrl: params.proxyUrl } : {}),
      });
    } else {
      if (!params.providerType) {
        return c.json(
          { ok: false, error: 'Either providerAccountId or providerType is required' },
          400,
        );
      }
      if (!runtime.providers.has(params.providerType)) {
        return c.json(
          { ok: false, error: `Provider type "${params.providerType}" is not registered` },
          400,
        );
      }
      providerType = params.providerType;
      const provider = runtime.providers.get(providerType);
      try {
        validatedConfig = provider.parseConfig(params.config ?? {});
        validatedSecret = provider.parseSecret(params.secret ?? {});
      } catch (err) {
        if (err instanceof z.ZodError) {
          return c.json(
            {
              ok: false,
              error: `Invalid "${providerType}" provider configuration or credentials`,
              issues: formatZodIssues(err),
            },
            400,
          );
        }
        throw err;
      }

      proxySelection = resolveCreateProviderProxy(params.proxyMode, params.proxyUrl);
    }

    if (!proxySelection.ok) {
      return c.json(
        {
          ok: false,
          error: proxySelection.error,
          issues: [{ path: 'proxyUrl', message: proxySelection.error }],
        },
        400,
      );
    }

    let effectiveProxyUrl: string | null;
    try {
      effectiveProxyUrl = resolveProviderProxyUrl(
        proxySelection.proxyMode,
        proxySelection.proxyUrl,
        settings.defaultProxyUrl,
      );
    } catch (err) {
      const diagnostic = translateProviderError(providerType, err);
      return c.json(
        {
          ok: false,
          verified: false,
          error: diagnostic.rawMessage,
          diagnostic,
        },
        400,
      );
    }

    const startedAt = runtime.now();
    try {
      const result = await runtime.providers.verifyCredentials(providerType, {
        config: validatedConfig,
        secret: validatedSecret,
        proxyUrl: effectiveProxyUrl,
        signal: AbortSignal.timeout(settings.httpTimeoutMs),
      });
      runtime.logger.info('verify', 'Provider credentials verified', {
        provider: providerType,
        accountId: params.providerAccountId ?? 'draft',
        latencyMs: result.latencyMs,
        identityId: result.identity.id,
        username: result.identity.username,
      });
      return c.json({
        ok: true,
        verified: true,
        result,
      });
    } catch (err) {
      const diagnostic = translateProviderError(providerType, err);
      const latencyMs = Math.max(0, runtime.now() - startedAt);
      runtime.logger.warn('verify', 'Provider credential verification failed', {
        provider: providerType,
        accountId: params.providerAccountId ?? 'draft',
        latencyMs,
        code: diagnostic.code,
        error: diagnostic.rawMessage,
      });
      return c.json({
        ok: false,
        verified: false,
        latencyMs,
        error: diagnostic.rawMessage,
        diagnostic,
      });
    }
  };

  // ---------------------------------------------------------------------------
  // Credential Verification (draft credentials or existing account)
  // ---------------------------------------------------------------------------
  app.post('/api/providers/verify', async (c) => {
    const body = await readOptionalJsonBody(c);
    if (!body.ok) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = verifyDraftProviderSchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid credential verification payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    return runCredentialVerification(c, parsed.data);
  });

  app.post('/api/providers/:id/verify', async (c) => {
    const id = c.req.param('id');
    const body = await readOptionalJsonBody(c);
    if (!body.ok) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = verifyAccountOverrideSchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid credential verification payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    return runCredentialVerification(c, {
      providerAccountId: id,
      ...parsed.data,
    });
  });

  // ---------------------------------------------------------------------------
  // Test Push with Bilingual Troubleshooting Diagnostics
  // ---------------------------------------------------------------------------
  app.post('/api/providers/:id/test-push', async (c) => {
    const id = c.req.param('id');
    const existing = runtime.db.db
      .select()
      .from(providerAccounts)
      .where(eq(providerAccounts.id, id))
      .get();

    if (!existing) {
      return c.json({ ok: false, error: 'Provider account not found' }, 404);
    }

    const body = await readOptionalJsonBody(c);
    if (!body.ok) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = testPushSchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid test push payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    const decoded = runtime.providers.decodeAccountRow(existing, runtime.secrets.encryptKey);
    if (!runtime.providers.isTargetTypeSupported(decoded.providerType, parsed.data.targetType)) {
      return c.json(
        {
          ok: false,
          error: `Provider type "${decoded.providerType}" does not support targetType "${parsed.data.targetType}"`,
        },
        400,
      );
    }

    const settings = readGatewaySettings(runtime.db);
    let effectiveProxy: string | null;
    try {
      effectiveProxy = resolveProviderProxyUrl(
        decoded.proxyMode,
        decoded.proxyUrl,
        settings.defaultProxyUrl,
      );
    } catch (err) {
      const diagnostic = translateProviderError(decoded.providerType, err);
      return c.json(
        {
          ok: false,
          delivered: false,
          latencyMs: 0,
          error: diagnostic.rawMessage,
          diagnostic,
        },
        400,
      );
    }
    const timestamp = new Date(runtime.now()).toISOString();
    const title = parsed.data.title ?? TEST_PUSH_DEFAULTS.title;
    const content =
      parsed.data.content ?? `通道连通性验证成功。\n- 账号：${decoded.name}\n- 时间：${timestamp}`;

    const startedAt = runtime.now();
    try {
      const result = await runtime.providers.send({
        account: decoded,
        targetType: parsed.data.targetType,
        targetId: parsed.data.targetId,
        message: {
          dispatchId: `test-push-${randomUUID()}`,
          deliveryJobId: `test-job-${randomUUID()}`,
          title,
          content,
          format: parsed.data.format,
          urgency: DEFAULT_PUSH.urgency,
          metadata: { source: 'chat-gateway-test-push' },
        },
        proxyUrl: effectiveProxy,
        settings,
        signal: AbortSignal.timeout(settings.httpTimeoutMs),
      });

      const latencyMs = Math.max(0, runtime.now() - startedAt);
      runtime.logger.info('test-push', 'Test push delivered', {
        account: decoded.name,
        provider: decoded.providerType,
        targetType: parsed.data.targetType,
        latencyMs,
        chunks: result.chunkCount,
        fallback: result.usedFallbackFormat || undefined,
      });
      return c.json({
        ok: true,
        delivered: true,
        latencyMs,
        result,
      });
    } catch (err) {
      const diagnostic = translateProviderError(decoded.providerType, err);
      const latencyMs = Math.max(0, runtime.now() - startedAt);
      runtime.logger.warn('test-push', 'Test push failed', {
        account: decoded.name,
        provider: decoded.providerType,
        targetType: parsed.data.targetType,
        latencyMs,
        code: diagnostic.code,
        error: diagnostic.rawMessage,
      });
      return c.json({
        ok: false,
        delivered: false,
        latencyMs,
        error: diagnostic.rawMessage,
        diagnostic,
      });
    }
  });

  // ---------------------------------------------------------------------------
  // On-Demand 120s Temporary Binding Sessions
  // ---------------------------------------------------------------------------
  app.post('/api/binding-sessions', async (c) => {
    const body = await readOptionalJsonBody(c);
    if (!body.ok) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = createBindingSessionSchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid binding session request payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    const existing = runtime.db.db
      .select()
      .from(providerAccounts)
      .where(eq(providerAccounts.id, parsed.data.providerAccountId))
      .get();

    if (!existing) {
      return c.json({ ok: false, error: 'Provider account not found' }, 404);
    }

    const decoded = runtime.providers.decodeAccountRow(existing, runtime.secrets.encryptKey);
    const settings = readGatewaySettings(runtime.db);
    let effectiveProxy: string | null;
    try {
      effectiveProxy = resolveProviderProxyUrl(
        decoded.proxyMode,
        decoded.proxyUrl,
        settings.defaultProxyUrl,
      );
    } catch (err) {
      const diagnostic = translateProviderError(decoded.providerType, err);
      return c.json({ ok: false, error: diagnostic.rawMessage, diagnostic }, 400);
    }

    const session = runtime.bindingSessions.startSession({
      account: decoded,
      proxyUrl: effectiveProxy,
      ...(parsed.data.ttlSeconds !== undefined ? { ttlMs: parsed.data.ttlSeconds * 1000 } : {}),
    });

    return c.json({ ok: true, session }, 201);
  });

  app.get('/api/binding-sessions', (c) => {
    const providerAccountId = c.req.query('providerAccountId') || undefined;
    return c.json({
      ok: true,
      sessions: runtime.bindingSessions.listSessions(providerAccountId),
    });
  });

  app.get('/api/binding-sessions/:id', (c) => {
    const id = c.req.param('id');
    const session = runtime.bindingSessions.getSession(id);
    if (!session) {
      return c.json({ ok: false, error: 'Binding session not found' }, 404);
    }
    return c.json({ ok: true, session });
  });

  app.delete('/api/binding-sessions/:id', (c) => {
    const id = c.req.param('id');
    const session = runtime.bindingSessions.cancelSession(id);
    if (!session) {
      return c.json({ ok: false, error: 'Binding session not found' }, 404);
    }
    return c.json({ ok: true, session });
  });
}
