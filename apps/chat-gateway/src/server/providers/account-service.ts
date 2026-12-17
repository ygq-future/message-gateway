import { randomUUID } from 'node:crypto';
import { encryptSecret, pushProviderTypeSchema, type PushProviderType } from '@mg/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { BINDING_DEFAULTS, PAYLOAD_LIMITS, RECORD_DEFAULTS } from '../../defaults';
import { channelBindings, providerAccounts, readGatewaySettings } from '../db';
import { translateProviderError, type PushErrorDiagnostic } from '../diagnostics';
import {
  providerAccountSecretAad,
  providerProxyModeSchema,
  providerProxyUrlFieldSchema,
  resolveCreateProviderProxy,
  resolveProviderProxyPatch,
  resolveProviderProxyUrl,
  type ProviderConfigObject,
  type ProviderProxyMode,
  type ProviderProxyResolution,
  type ProviderSecretObject,
} from './index';
import type { ChatGatewayRuntime } from '../runtime';

export const createProviderAccountSchema = z
  .object({
    providerType: pushProviderTypeSchema,
    name: z.string().trim().min(1, 'Account name is required').max(PAYLOAD_LIMITS.accountNameChars),
    enabled: z.boolean().default(RECORD_DEFAULTS.enabled),
    config: z.record(z.string(), z.unknown()).default({}),
    secret: z.record(z.string(), z.unknown()),
    proxyMode: providerProxyModeSchema.optional(),
    proxyUrl: providerProxyUrlFieldSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.proxyMode === 'custom' && !value.proxyUrl) {
      ctx.addIssue({
        code: 'custom',
        path: ['proxyUrl'],
        message: 'Proxy URL is required when a custom proxy is selected',
      });
    }
  });

export const verifyDraftProviderSchema = z.object({
  providerAccountId: z.string().trim().min(1).optional(),
  providerType: pushProviderTypeSchema.optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  secret: z.record(z.string(), z.unknown()).optional(),
  proxyMode: providerProxyModeSchema.optional(),
  proxyUrl: providerProxyUrlFieldSchema.optional(),
});

export const createBindingSessionSchema = z.object({
  providerAccountId: z.string().trim().min(1, 'providerAccountId is required'),
  ttlSeconds: z
    .number()
    .int()
    .min(Math.ceil(BINDING_DEFAULTS.minTtlMs / 1000))
    .max(Math.floor(BINDING_DEFAULTS.maxTtlMs / 1000))
    .optional(),
});

export function formatServiceIssues(err: z.ZodError) {
  return err.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
}

export function listProviderAccountSummaries(
  runtime: ChatGatewayRuntime,
  filters?: { providerType?: PushProviderType; enabled?: boolean },
) {
  const conditions = [];
  if (filters?.providerType) {
    conditions.push(eq(providerAccounts.providerType, filters.providerType));
  }
  if (filters?.enabled !== undefined) {
    conditions.push(eq(providerAccounts.enabled, filters.enabled));
  }

  const rows =
    conditions.length > 0
      ? runtime.db.db
          .select()
          .from(providerAccounts)
          .where(and(...conditions))
          .orderBy(asc(providerAccounts.createdAt), asc(providerAccounts.id))
          .all()
      : runtime.db.db
          .select()
          .from(providerAccounts)
          .orderBy(asc(providerAccounts.createdAt), asc(providerAccounts.id))
          .all();

  const bindingCounts = runtime.db.db
    .select({
      providerAccountId: channelBindings.providerAccountId,
      count: sql<number>`count(*)`,
    })
    .from(channelBindings)
    .groupBy(channelBindings.providerAccountId)
    .all();

  const countByAccount = new Map<string, number>();
  for (const row of bindingCounts) {
    countByAccount.set(row.providerAccountId, Number(row.count));
  }

  return rows.map((row) =>
    runtime.providers.sanitizeAccountRow(
      row,
      countByAccount.get(row.id) ?? 0,
      runtime.secrets.encryptKey,
    ),
  );
}

export function createProviderAccountRecord(
  runtime: ChatGatewayRuntime,
  input: z.infer<typeof createProviderAccountSchema>,
):
  | { ok: true; account: ReturnType<ChatGatewayRuntime['providers']['sanitizeAccountRow']> }
  | { ok: false; status: 400; error: string; issues?: Array<{ path: string; message: string }> } {
  if (!runtime.providers.has(input.providerType)) {
    return {
      ok: false,
      status: 400,
      error: `Provider type "${input.providerType}" is not registered`,
    };
  }
  const provider = runtime.providers.get(input.providerType);
  let validatedConfig: Record<string, unknown>;
  let validatedSecret: Record<string, unknown>;
  try {
    validatedConfig = provider.parseConfig(input.config);
    validatedSecret = provider.parseSecret(input.secret);
  } catch (err) {
    if (err instanceof z.ZodError) {
      return {
        ok: false,
        status: 400,
        error: `Invalid "${input.providerType}" provider configuration or credentials`,
        issues: formatServiceIssues(err),
      };
    }
    throw err;
  }

  const proxy = resolveCreateProviderProxy(input.proxyMode, input.proxyUrl);
  if (!proxy.ok) {
    return {
      ok: false,
      status: 400,
      error: proxy.error,
      issues: [{ path: 'proxyUrl', message: proxy.error }],
    };
  }

  const id = randomUUID();
  const nowIso = new Date(runtime.now()).toISOString();
  const secretEnc = encryptSecret(
    JSON.stringify(validatedSecret),
    runtime.secrets.encryptKey,
    providerAccountSecretAad(id),
  );

  const inserted = {
    id,
    providerType: input.providerType,
    name: input.name,
    enabled: input.enabled,
    configJson: JSON.stringify(validatedConfig),
    secretEnc,
    proxyMode: proxy.proxyMode,
    proxyUrl: proxy.proxyUrl,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  runtime.db.db.insert(providerAccounts).values(inserted).run();
  return {
    ok: true,
    account: runtime.providers.sanitizeAccountRow(inserted, 0, runtime.secrets.encryptKey),
  };
}

export async function verifyProviderCredentialsRecord(
  runtime: ChatGatewayRuntime,
  params: {
    providerAccountId?: string;
    providerType?: PushProviderType;
    config?: Record<string, unknown>;
    secret?: Record<string, unknown>;
    proxyMode?: ProviderProxyMode;
    proxyUrl?: string | null;
  },
): Promise<{
  status: 200 | 400 | 404;
  body: Record<string, unknown>;
}> {
  const settings = readGatewaySettings(runtime.db);
  let providerType: PushProviderType;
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
      return { status: 404, body: { ok: false, error: 'Provider account not found' } };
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
        return {
          status: 400,
          body: {
            ok: false,
            error: 'Invalid provider configuration or credentials',
            issues: formatServiceIssues(err),
          },
        };
      }
      throw err;
    }
    proxySelection = resolveProviderProxyPatch(decoded, {
      ...(params.proxyMode !== undefined ? { proxyMode: params.proxyMode } : {}),
      ...(params.proxyUrl !== undefined ? { proxyUrl: params.proxyUrl } : {}),
    });
  } else {
    if (!params.providerType) {
      return {
        status: 400,
        body: { ok: false, error: 'Either providerAccountId or providerType is required' },
      };
    }
    if (!runtime.providers.has(params.providerType)) {
      return {
        status: 400,
        body: { ok: false, error: `Provider type "${params.providerType}" is not registered` },
      };
    }
    providerType = params.providerType;
    const provider = runtime.providers.get(providerType);
    try {
      validatedConfig = provider.parseConfig(params.config ?? {});
      validatedSecret = provider.parseSecret(params.secret ?? {});
    } catch (err) {
      if (err instanceof z.ZodError) {
        return {
          status: 400,
          body: {
            ok: false,
            error: `Invalid "${providerType}" provider configuration or credentials`,
            issues: formatServiceIssues(err),
          },
        };
      }
      throw err;
    }
    proxySelection = resolveCreateProviderProxy(params.proxyMode, params.proxyUrl);
  }

  if (!proxySelection.ok) {
    return {
      status: 400,
      body: {
        ok: false,
        error: proxySelection.error,
        issues: [{ path: 'proxyUrl', message: proxySelection.error }],
      },
    };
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
    return {
      status: 400,
      body: { ok: false, verified: false, error: diagnostic.rawMessage, diagnostic },
    };
  }

  const startedAt = runtime.now();
  try {
    const result = await runtime.providers.verifyCredentials(providerType, {
      config: validatedConfig,
      secret: validatedSecret,
      proxyUrl: effectiveProxyUrl,
      signal: AbortSignal.timeout(settings.httpTimeoutMs),
    });
    return { status: 200, body: { ok: true, verified: true, result } };
  } catch (err) {
    const diagnostic = translateProviderError(providerType, err);
    const latencyMs = Math.max(0, runtime.now() - startedAt);
    return {
      status: 200,
      body: { ok: false, verified: false, latencyMs, error: diagnostic.rawMessage, diagnostic },
    };
  }
}

export function startBindingSessionRecord(
  runtime: ChatGatewayRuntime,
  input: z.infer<typeof createBindingSessionSchema>,
):
  | { ok: true; session: ReturnType<ChatGatewayRuntime['bindingSessions']['startSession']> }
  | { ok: false; status: 400 | 404; error: string; diagnostic?: PushErrorDiagnostic } {
  const existing = runtime.db.db
    .select()
    .from(providerAccounts)
    .where(eq(providerAccounts.id, input.providerAccountId))
    .get();
  if (!existing) {
    return { ok: false, status: 404, error: 'Provider account not found' };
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
    return { ok: false, status: 400, error: diagnostic.rawMessage, diagnostic };
  }
  const session = runtime.bindingSessions.startSession({
    account: decoded,
    proxyUrl: effectiveProxy,
    ...(input.ttlSeconds !== undefined ? { ttlMs: input.ttlSeconds * 1000 } : {}),
  });
  return { ok: true, session };
}
