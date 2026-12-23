import { randomUUID } from 'node:crypto';
import {
  SecretRequiredError,
  decryptSecret,
  decryptStoredProxyUrl,
  encryptSecret,
  encryptStoredProxyUrl,
  formatZodIssues,
  preserveRedactedProxyUrl,
  pushProviderTypeSchema,
  readJsonBody,
  resolveUpdatedSecret,
} from '@mg/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { PROXY_UNAVAILABLE_CODE } from '@mg/shared/contracts';
import { PAYLOAD_LIMITS, RECORD_DEFAULTS } from '../defaults';
import { channelBindings, providerAccounts } from '../db';
import {
  providerAccountProxyAad,
  providerAccountSecretAad,
  providerProxyModeSchema,
  providerProxyUrlFieldSchema,
  resolveCreateProviderProxy,
  resolveProviderProxyPatch,
} from '../providers';
import type { ChatGatewayRuntime } from '../runtime';

const createProviderAccountSchema = z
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

const updateProviderAccountSchema = z.object({
  providerType: pushProviderTypeSchema.optional(),
  name: z.string().trim().min(1).max(PAYLOAD_LIMITS.accountNameChars).optional(),
  enabled: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  secret: z.record(z.string(), z.unknown()).optional(),
  proxyMode: providerProxyModeSchema.optional(),
  proxyUrl: providerProxyUrlFieldSchema.optional(),
});

export function registerAdminProviderRoutes(app: Hono, runtime: ChatGatewayRuntime): void {
  // Type-level abstraction catalog: each registered type supports unlimited accounts.
  app.get('/api/provider-types', (c) => {
    return c.json({
      ok: true,
      providerTypes: runtime.providers.listMetadata(),
    });
  });

  app.get('/api/providers', (c) => {
    const providerTypeParam = c.req.query('providerType');
    const enabledParam = c.req.query('enabled');

    const conditions = [];
    if (providerTypeParam) {
      const parsedType = pushProviderTypeSchema.safeParse(providerTypeParam);
      if (!parsedType.success || !runtime.providers.has(parsedType.data)) {
        return c.json({ ok: false, error: `Unsupported providerType "${providerTypeParam}"` }, 400);
      }
      conditions.push(eq(providerAccounts.providerType, parsedType.data));
    }
    if (enabledParam === 'true' || enabledParam === 'false') {
      conditions.push(eq(providerAccounts.enabled, enabledParam === 'true'));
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

    return c.json({
      ok: true,
      accounts: rows.map((row) =>
        runtime.providers.sanitizeAccountRow(
          row,
          countByAccount.get(row.id) ?? 0,
          runtime.secrets.encryptKey,
        ),
      ),
    });
  });

  app.get('/api/providers/:id', (c) => {
    const id = c.req.param('id');
    const row = runtime.db.db
      .select()
      .from(providerAccounts)
      .where(eq(providerAccounts.id, id))
      .get();

    if (!row) {
      return c.json({ ok: false, error: 'Provider account not found' }, 404);
    }

    const bindingCountRow = runtime.db.db
      .select({ count: sql<number>`count(*)` })
      .from(channelBindings)
      .where(eq(channelBindings.providerAccountId, id))
      .get();

    return c.json({
      ok: true,
      account: runtime.providers.sanitizeAccountRow(
        row,
        Number(bindingCountRow?.count ?? 0),
        runtime.secrets.encryptKey,
      ),
    });
  });

  app.post('/api/providers', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = createProviderAccountSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid provider account payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    const input = parsed.data;
    if (!runtime.providers.has(input.providerType)) {
      return c.json(
        { ok: false, error: `Provider type "${input.providerType}" is not registered` },
        400,
      );
    }

    const provider = runtime.providers.get(input.providerType);
    let validatedConfig: Record<string, unknown>;
    let validatedSecret: Record<string, unknown>;
    try {
      validatedConfig = provider.parseConfig(input.config);
      validatedSecret = provider.parseSecret(input.secret);
    } catch (err) {
      if (err instanceof z.ZodError) {
        return c.json(
          {
            ok: false,
            error: `Invalid "${input.providerType}" provider configuration or credentials`,
            issues: formatZodIssues(err),
          },
          400,
        );
      }
      throw err;
    }

    const proxy = resolveCreateProviderProxy(input.proxyMode, input.proxyUrl);
    if (!proxy.ok) {
      return c.json(
        { ok: false, error: proxy.error, issues: [{ path: 'proxyUrl', message: proxy.error }] },
        400,
      );
    }
    if (proxy.proxyMode === 'custom' && proxy.proxyUrl && runtime.checkCustomProxy) {
      const check = await runtime.checkCustomProxy(proxy.proxyUrl);
      if (!check.ok) {
        return c.json(
          {
            ok: false,
            code: PROXY_UNAVAILABLE_CODE,
            error: `自定义代理不可用，无法添加：${check.error}`,
            proxyError: check.error,
          },
          400,
        );
      }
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
      proxyUrl: encryptStoredProxyUrl(
        proxy.proxyUrl,
        runtime.secrets.encryptKey,
        providerAccountProxyAad(id),
      ),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    runtime.db.db.insert(providerAccounts).values(inserted).run();

    return c.json(
      {
        ok: true,
        account: runtime.providers.sanitizeAccountRow(inserted, 0, runtime.secrets.encryptKey),
      },
      201,
    );
  });

  app.patch('/api/providers/:id', async (c) => {
    const id = c.req.param('id');
    const existing = runtime.db.db
      .select()
      .from(providerAccounts)
      .where(eq(providerAccounts.id, id))
      .get();

    if (!existing) {
      return c.json({ ok: false, error: 'Provider account not found' }, 404);
    }

    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = updateProviderAccountSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid provider account update payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    const patch = parsed.data;
    const existingType = pushProviderTypeSchema.parse(existing.providerType);
    if (patch.providerType !== undefined && patch.providerType !== existingType) {
      return c.json({ ok: false, error: 'Cannot change providerType of an existing account' }, 400);
    }

    const provider = runtime.providers.get(existingType);
    const existingConfig = provider.parseConfig(JSON.parse(existing.configJson));

    let validatedConfig: Record<string, unknown> = existingConfig;
    let nextSecretJson: string | undefined;
    try {
      if (patch.config !== undefined) {
        validatedConfig = provider.parseConfig({ ...existingConfig, ...patch.config });
      }
      if (patch.secret !== undefined) {
        const updatedSecret = provider.parseOptionalSecretUpdate(patch.secret);
        if (updatedSecret !== undefined) {
          nextSecretJson = JSON.stringify(updatedSecret);
        }
      }
    } catch (err) {
      if (err instanceof z.ZodError) {
        return c.json(
          {
            ok: false,
            error: 'Invalid provider account config or credentials',
            issues: formatZodIssues(err),
          },
          400,
        );
      }
      throw err;
    }

    let secretChanged = false;
    let nextSecretEnc = existing.secretEnc;
    if (nextSecretJson !== undefined) {
      try {
        const currentPlain = decryptSecret(
          existing.secretEnc,
          runtime.secrets.encryptKey,
          providerAccountSecretAad(existing.id),
        );
        secretChanged = nextSecretJson !== currentPlain;
      } catch {
        secretChanged = true;
      }
      if (secretChanged) {
        try {
          nextSecretEnc = resolveUpdatedSecret(
            nextSecretJson,
            existing.secretEnc,
            runtime.secrets.encryptKey,
            providerAccountSecretAad(existing.id),
          );
        } catch (err) {
          if (err instanceof SecretRequiredError) {
            return c.json({ ok: false, error: err.message }, 400);
          }
          throw err;
        }
      }
    }

    const existingProxyPlain = decryptStoredProxyUrl(
      existing.proxyUrl,
      runtime.secrets.encryptKey,
      providerAccountProxyAad(id),
    );
    const proxy = resolveProviderProxyPatch(
      { proxyMode: existing.proxyMode, proxyUrl: existingProxyPlain },
      {
        ...patch,
        ...(patch.proxyUrl !== undefined
          ? { proxyUrl: preserveRedactedProxyUrl(patch.proxyUrl, existingProxyPlain) }
          : {}),
      },
    );
    if (!proxy.ok) {
      return c.json(
        { ok: false, error: proxy.error, issues: [{ path: 'proxyUrl', message: proxy.error }] },
        400,
      );
    }
    const proxyChanged =
      proxy.proxyMode !== existing.proxyMode || proxy.proxyUrl !== existingProxyPlain;
    const newlyEnabling = patch.enabled === true && !existing.enabled;
    if (
      (proxyChanged || newlyEnabling) &&
      proxy.proxyMode === 'custom' &&
      proxy.proxyUrl &&
      runtime.checkCustomProxy
    ) {
      const check = await runtime.checkCustomProxy(proxy.proxyUrl);
      if (!check.ok) {
        return c.json(
          {
            ok: false,
            code: PROXY_UNAVAILABLE_CODE,
            error: `自定义代理不可用，无法保存：${check.error}`,
            proxyError: check.error,
          },
          400,
        );
      }
    }

    const nextName = patch.name ?? existing.name;
    const nextEnabled = patch.enabled ?? existing.enabled;
    const nextConfigJson = JSON.stringify(validatedConfig);
    const configChanged = nextConfigJson !== existing.configJson;
    const enabledChanged = nextEnabled !== existing.enabled;
    const runtimeChanged = configChanged || secretChanged || proxyChanged || enabledChanged;

    let updated = existing;
    if (runtimeChanged || nextName !== existing.name) {
      const nowIso = new Date(runtime.now()).toISOString();
      const nextProxyUrlStored = proxyChanged
        ? encryptStoredProxyUrl(
            proxy.proxyUrl,
            runtime.secrets.encryptKey,
            providerAccountProxyAad(id),
          )
        : existing.proxyUrl;
      updated = {
        ...existing,
        name: nextName,
        enabled: nextEnabled,
        configJson: nextConfigJson,
        secretEnc: nextSecretEnc,
        proxyMode: proxy.proxyMode,
        proxyUrl: nextProxyUrlStored,
        updatedAt: nowIso,
      };

      runtime.db.db
        .update(providerAccounts)
        .set({
          name: updated.name,
          enabled: updated.enabled,
          configJson: updated.configJson,
          secretEnc: updated.secretEnc,
          proxyMode: updated.proxyMode,
          proxyUrl: updated.proxyUrl,
          updatedAt: updated.updatedAt,
        })
        .where(eq(providerAccounts.id, id))
        .run();

      if (runtimeChanged) {
        runtime.providers.invalidateAccountCache(id, existingType);
      }
    }

    const bindingCountRow = runtime.db.db
      .select({ count: sql<number>`count(*)` })
      .from(channelBindings)
      .where(eq(channelBindings.providerAccountId, id))
      .get();

    return c.json({
      ok: true,
      account: runtime.providers.sanitizeAccountRow(
        updated,
        Number(bindingCountRow?.count ?? 0),
        runtime.secrets.encryptKey,
      ),
    });
  });

  app.delete('/api/providers/:id', (c) => {
    const id = c.req.param('id');
    const existing = runtime.db.db
      .select()
      .from(providerAccounts)
      .where(eq(providerAccounts.id, id))
      .get();

    if (!existing) {
      return c.json({ ok: false, error: 'Provider account not found' }, 404);
    }

    const providerType = pushProviderTypeSchema.parse(existing.providerType);
    runtime.db.db.delete(providerAccounts).where(eq(providerAccounts.id, id)).run();
    runtime.providers.invalidateAccountCache(id, providerType);

    return c.json({ ok: true, deletedId: id });
  });
}
