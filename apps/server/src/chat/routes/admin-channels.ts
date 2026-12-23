import { randomUUID } from 'node:crypto';
import { formatZodIssues, pushProviderTypeSchema, readJsonBody } from '@mg/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { PAYLOAD_LIMITS, RECORD_DEFAULTS } from '../defaults';
import { channelAliases, channelBindings, providerAccounts } from '../db';
import {
  createDestination,
  createDestinationGroup,
  createDestinationGroupSchema,
  createDestinationSchema,
  destinationTestPushSchema,
  listChannelSummaries,
  sendDestinationTestPush,
  switchBindingProvider,
  switchBindingProviderSchema,
  updateDestination,
  updateDestinationGroup,
  updateDestinationGroupSchema,
  updateDestinationSchema,
} from '../destinations';
import { providerTargetTypeSchema } from '../providers';
import type { ChatGatewayRuntime } from '../runtime';

const ALIAS_SLUG_PATTERN = `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,${PAYLOAD_LIMITS.aliasSlugChars - 1}}$`;
const ALIAS_SLUG_RE = new RegExp(ALIAS_SLUG_PATTERN);
const ALIAS_SLUG_MESSAGE = `Alias must match ${ALIAS_SLUG_PATTERN}`;

const createChannelAliasSchema = z.object({
  alias: z.string().trim().regex(ALIAS_SLUG_RE, ALIAS_SLUG_MESSAGE),
  displayName: z.string().trim().min(1).max(PAYLOAD_LIMITS.displayNameChars),
  description: z.string().trim().max(PAYLOAD_LIMITS.descriptionChars).nullable().optional(),
  enabled: z.boolean().default(RECORD_DEFAULTS.enabled),
});

const updateChannelAliasSchema = z.object({
  alias: z.string().trim().regex(ALIAS_SLUG_RE, ALIAS_SLUG_MESSAGE).optional(),
  displayName: z.string().trim().min(1).max(PAYLOAD_LIMITS.displayNameChars).optional(),
  description: z.string().trim().max(PAYLOAD_LIMITS.descriptionChars).nullable().optional(),
  enabled: z.boolean().optional(),
});

const createChannelBindingSchema = z.object({
  channelAliasId: z.string().trim().min(1),
  providerAccountId: z.string().trim().min(1),
  targetType: providerTargetTypeSchema,
  targetId: z.string().trim().min(1).max(PAYLOAD_LIMITS.targetIdChars),
  targetLabel: z.string().trim().max(PAYLOAD_LIMITS.targetLabelChars).nullable().optional(),
  enabled: z.boolean().default(RECORD_DEFAULTS.enabled),
});

const createBindingUnderChannelSchema = createChannelBindingSchema.omit({
  channelAliasId: true,
});

const updateChannelBindingSchema = z.object({
  providerAccountId: z.string().trim().min(1).optional(),
  targetType: providerTargetTypeSchema.optional(),
  targetId: z.string().trim().min(1).max(PAYLOAD_LIMITS.targetIdChars).optional(),
  targetLabel: z.string().trim().max(PAYLOAD_LIMITS.targetLabelChars).nullable().optional(),
  enabled: z.boolean().optional(),
});

export function registerAdminChannelRoutes(app: Hono, runtime: ChatGatewayRuntime): void {
  // ---------------------------------------------------------------------------
  // Channel Aliases CRUD
  // ---------------------------------------------------------------------------
  app.get('/api/channels', (c) => {
    const aliases = runtime.db.db
      .select()
      .from(channelAliases)
      .orderBy(asc(channelAliases.alias))
      .all();

    const bindingRows = runtime.db.db
      .select({
        id: channelBindings.id,
        channelAliasId: channelBindings.channelAliasId,
        providerAccountId: channelBindings.providerAccountId,
        providerAccountName: providerAccounts.name,
        providerType: providerAccounts.providerType,
        providerAccountEnabled: providerAccounts.enabled,
        targetType: channelBindings.targetType,
        targetId: channelBindings.targetId,
        targetLabel: channelBindings.targetLabel,
        chatKind: channelBindings.chatKind,
        enabled: channelBindings.enabled,
        createdAt: channelBindings.createdAt,
        updatedAt: channelBindings.updatedAt,
      })
      .from(channelBindings)
      .innerJoin(providerAccounts, eq(channelBindings.providerAccountId, providerAccounts.id))
      .orderBy(asc(channelBindings.createdAt), asc(channelBindings.id))
      .all();

    const byAlias = new Map<string, typeof bindingRows>();
    for (const binding of bindingRows) {
      const list = byAlias.get(binding.channelAliasId) ?? [];
      list.push(binding);
      byAlias.set(binding.channelAliasId, list);
    }

    return c.json({
      ok: true,
      channels: aliases.map((row) => {
        const bindings = byAlias.get(row.id) ?? [];
        return {
          ...row,
          bindingCount: bindings.length,
          activeBindingCount: bindings.filter((b) => b.enabled && b.providerAccountEnabled).length,
          bindings,
        };
      }),
    });
  });

  app.get('/api/channels/:id', (c) => {
    const id = c.req.param('id');
    const row = runtime.db.db.select().from(channelAliases).where(eq(channelAliases.id, id)).get();

    if (!row) {
      return c.json({ ok: false, error: 'Channel alias not found' }, 404);
    }

    const bindings = runtime.db.db
      .select({
        id: channelBindings.id,
        channelAliasId: channelBindings.channelAliasId,
        providerAccountId: channelBindings.providerAccountId,
        providerAccountName: providerAccounts.name,
        providerType: providerAccounts.providerType,
        providerAccountEnabled: providerAccounts.enabled,
        targetType: channelBindings.targetType,
        targetId: channelBindings.targetId,
        targetLabel: channelBindings.targetLabel,
        chatKind: channelBindings.chatKind,
        enabled: channelBindings.enabled,
        createdAt: channelBindings.createdAt,
        updatedAt: channelBindings.updatedAt,
      })
      .from(channelBindings)
      .innerJoin(providerAccounts, eq(channelBindings.providerAccountId, providerAccounts.id))
      .where(eq(channelBindings.channelAliasId, id))
      .orderBy(asc(channelBindings.createdAt), asc(channelBindings.id))
      .all();

    return c.json({
      ok: true,
      channel: {
        ...row,
        bindingCount: bindings.length,
        activeBindingCount: bindings.filter((b) => b.enabled && b.providerAccountEnabled).length,
        bindings,
      },
    });
  });

  app.post('/api/channels', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = createChannelAliasSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid channel alias payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    const nowIso = new Date(runtime.now()).toISOString();
    const record = {
      id: randomUUID(),
      alias: parsed.data.alias,
      displayName: parsed.data.displayName,
      description: parsed.data.description ?? null,
      enabled: parsed.data.enabled,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    try {
      runtime.db.db.insert(channelAliases).values(record).run();
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
        return c.json(
          { ok: false, error: `Channel alias "${parsed.data.alias}" already exists` },
          409,
        );
      }
      throw err;
    }

    return c.json({ ok: true, channel: { ...record, bindingCount: 0, bindings: [] } }, 201);
  });

  app.patch('/api/channels/:id', async (c) => {
    const id = c.req.param('id');
    const existing = runtime.db.db
      .select()
      .from(channelAliases)
      .where(eq(channelAliases.id, id))
      .get();

    if (!existing) {
      return c.json({ ok: false, error: 'Channel alias not found' }, 404);
    }

    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = updateChannelAliasSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid channel alias update payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    const nextAlias = parsed.data.alias ?? existing.alias;
    const nextDisplayName = parsed.data.displayName ?? existing.displayName;
    const nextDescription =
      parsed.data.description === undefined ? existing.description : parsed.data.description;
    const nextEnabled = parsed.data.enabled ?? existing.enabled;

    if (
      nextAlias === existing.alias &&
      nextDisplayName === existing.displayName &&
      nextDescription === existing.description &&
      nextEnabled === existing.enabled
    ) {
      return c.json({ ok: true, channel: existing });
    }

    const updated = {
      ...existing,
      alias: nextAlias,
      displayName: nextDisplayName,
      description: nextDescription,
      enabled: nextEnabled,
      updatedAt: new Date(runtime.now()).toISOString(),
    };

    try {
      runtime.db.db
        .update(channelAliases)
        .set({
          alias: updated.alias,
          displayName: updated.displayName,
          description: updated.description,
          enabled: updated.enabled,
          updatedAt: updated.updatedAt,
        })
        .where(eq(channelAliases.id, id))
        .run();
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
        return c.json({ ok: false, error: `Channel alias "${updated.alias}" already exists` }, 409);
      }
      throw err;
    }

    return c.json({ ok: true, channel: updated });
  });

  app.delete('/api/channels/:id', (c) => {
    const id = c.req.param('id');
    const existing = runtime.db.db
      .select({ id: channelAliases.id })
      .from(channelAliases)
      .where(eq(channelAliases.id, id))
      .get();

    if (!existing) {
      return c.json({ ok: false, error: 'Channel alias not found' }, 404);
    }

    runtime.db.db.delete(channelAliases).where(eq(channelAliases.id, id)).run();
    return c.json({ ok: true, deletedId: id });
  });

  // ---------------------------------------------------------------------------
  // Channel Bindings CRUD (1-to-many across arbitrary provider accounts)
  // ---------------------------------------------------------------------------
  const createBinding = (c: Context, input: z.infer<typeof createChannelBindingSchema>) => {
    const aliasRow = runtime.db.db
      .select({ id: channelAliases.id })
      .from(channelAliases)
      .where(eq(channelAliases.id, input.channelAliasId))
      .get();
    if (!aliasRow) {
      return c.json({ ok: false, error: 'Channel alias not found' }, 404);
    }

    const accountRow = runtime.db.db
      .select()
      .from(providerAccounts)
      .where(eq(providerAccounts.id, input.providerAccountId))
      .get();
    if (!accountRow) {
      return c.json({ ok: false, error: 'Provider account not found' }, 404);
    }

    const providerType = pushProviderTypeSchema.parse(accountRow.providerType);
    if (!runtime.providers.isTargetTypeSupported(providerType, input.targetType)) {
      return c.json(
        {
          ok: false,
          error: `Provider type "${providerType}" does not support targetType "${input.targetType}"`,
        },
        400,
      );
    }

    const nowIso = new Date(runtime.now()).toISOString();
    const record = {
      id: randomUUID(),
      channelAliasId: input.channelAliasId,
      providerAccountId: input.providerAccountId,
      targetType: input.targetType,
      targetId: input.targetId,
      targetLabel: input.targetLabel ?? null,
      enabled: input.enabled,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    try {
      runtime.db.db.insert(channelBindings).values(record).run();
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
        return c.json(
          {
            ok: false,
            error:
              'An identical binding already exists for this channel alias and provider account',
          },
          409,
        );
      }
      throw err;
    }

    return c.json(
      {
        ok: true,
        binding: {
          ...record,
          providerAccountName: accountRow.name,
          providerType,
        },
      },
      201,
    );
  };

  app.get('/api/bindings', (c) => {
    const channelAliasId = c.req.query('channelAliasId');
    const providerAccountId = c.req.query('providerAccountId');

    const conditions = [];
    if (channelAliasId) {
      conditions.push(eq(channelBindings.channelAliasId, channelAliasId));
    }
    if (providerAccountId) {
      conditions.push(eq(channelBindings.providerAccountId, providerAccountId));
    }

    const baseQuery = runtime.db.db
      .select({
        id: channelBindings.id,
        channelAliasId: channelBindings.channelAliasId,
        channelAlias: channelAliases.alias,
        providerAccountId: channelBindings.providerAccountId,
        providerAccountName: providerAccounts.name,
        providerType: providerAccounts.providerType,
        providerAccountEnabled: providerAccounts.enabled,
        targetType: channelBindings.targetType,
        targetId: channelBindings.targetId,
        targetLabel: channelBindings.targetLabel,
        chatKind: channelBindings.chatKind,
        enabled: channelBindings.enabled,
        createdAt: channelBindings.createdAt,
        updatedAt: channelBindings.updatedAt,
      })
      .from(channelBindings)
      .innerJoin(channelAliases, eq(channelBindings.channelAliasId, channelAliases.id))
      .innerJoin(providerAccounts, eq(channelBindings.providerAccountId, providerAccounts.id));

    const rows =
      conditions.length > 0
        ? baseQuery
            .where(and(...conditions))
            .orderBy(asc(channelBindings.createdAt), asc(channelBindings.id))
            .all()
        : baseQuery.orderBy(asc(channelBindings.createdAt), asc(channelBindings.id)).all();

    return c.json({ ok: true, bindings: rows });
  });

  app.post('/api/bindings', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = createChannelBindingSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid channel binding payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    return createBinding(c, parsed.data);
  });

  app.post('/api/channels/:id/bindings', async (c) => {
    const channelAliasId = c.req.param('id');
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = createBindingUnderChannelSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid channel binding payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    return createBinding(c, { ...parsed.data, channelAliasId });
  });

  app.patch('/api/bindings/:id', async (c) => {
    const id = c.req.param('id');
    const existing = runtime.db.db
      .select()
      .from(channelBindings)
      .where(eq(channelBindings.id, id))
      .get();

    if (!existing) {
      return c.json({ ok: false, error: 'Channel binding not found' }, 404);
    }

    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = updateChannelBindingSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid channel binding update payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    const nextAccountId = parsed.data.providerAccountId ?? existing.providerAccountId;
    const accountRow = runtime.db.db
      .select()
      .from(providerAccounts)
      .where(eq(providerAccounts.id, nextAccountId))
      .get();
    if (!accountRow) {
      return c.json({ ok: false, error: 'Provider account not found' }, 404);
    }

    const nextTargetType = providerTargetTypeSchema.parse(
      parsed.data.targetType ?? existing.targetType,
    );
    const providerType = pushProviderTypeSchema.parse(accountRow.providerType);
    if (!runtime.providers.isTargetTypeSupported(providerType, nextTargetType)) {
      return c.json(
        {
          ok: false,
          error: `Provider type "${providerType}" does not support targetType "${nextTargetType}"`,
        },
        400,
      );
    }

    const nextTargetId = parsed.data.targetId ?? existing.targetId;
    const nextTargetLabel =
      parsed.data.targetLabel === undefined ? existing.targetLabel : parsed.data.targetLabel;
    const nextEnabled = parsed.data.enabled ?? existing.enabled;

    if (
      nextAccountId === existing.providerAccountId &&
      nextTargetType === existing.targetType &&
      nextTargetId === existing.targetId &&
      nextTargetLabel === existing.targetLabel &&
      nextEnabled === existing.enabled
    ) {
      return c.json({ ok: true, binding: existing });
    }

    const updated = {
      ...existing,
      providerAccountId: nextAccountId,
      targetType: nextTargetType,
      targetId: nextTargetId,
      targetLabel: nextTargetLabel,
      enabled: nextEnabled,
      updatedAt: new Date(runtime.now()).toISOString(),
    };

    try {
      runtime.db.db
        .update(channelBindings)
        .set({
          providerAccountId: updated.providerAccountId,
          targetType: updated.targetType,
          targetId: updated.targetId,
          targetLabel: updated.targetLabel,
          enabled: updated.enabled,
          updatedAt: updated.updatedAt,
        })
        .where(eq(channelBindings.id, id))
        .run();
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
        return c.json(
          {
            ok: false,
            error:
              'An identical binding already exists for this channel alias and provider account',
          },
          409,
        );
      }
      throw err;
    }

    return c.json({
      ok: true,
      binding: {
        ...updated,
        providerAccountName: accountRow.name,
        providerType,
      },
    });
  });

  app.get('/api/destinations', (c) => {
    const channels = listChannelSummaries(runtime, { includeDisabled: true, detailed: true });
    return c.json({ ok: true, destinations: channels, stale: false });
  });

  app.post('/api/destinations', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = createDestinationSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid destination payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    const result = createDestination(runtime, parsed.data);
    if (!result.ok) {
      return c.json(
        {
          ok: false,
          code: result.code,
          error: result.error,
          ...(result.existingDestination
            ? { existingDestination: result.existingDestination }
            : {}),
        },
        result.status,
      );
    }
    return c.json(
      { ok: true, destination: result.destination, ...(result.reused ? { reused: true } : {}) },
      result.reused ? 200 : 201,
    );
  });

  app.patch('/api/destinations/:id', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = updateDestinationSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid destination payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    const result = updateDestination(runtime, c.req.param('id'), parsed.data);
    if (!result.ok)
      return c.json({ ok: false, code: result.code, error: result.error }, result.status);
    return c.json({ ok: true, destination: result.destination });
  });

  app.post('/api/destinations/:id/test', async (c) => {
    let rawBody: unknown = {};
    const text = await c.req.text();
    if (text.trim().length > 0) {
      try {
        rawBody = JSON.parse(text);
      } catch {
        return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
      }
    }
    const parsed = destinationTestPushSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid test push payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    const outcome = await sendDestinationTestPush(runtime, c.req.param('id'), parsed.data);
    return c.json(
      {
        ok: outcome.ok,
        delivered: outcome.delivered,
        latencyMs: outcome.latencyMs,
        ...(outcome.bindingId ? { bindingId: outcome.bindingId } : {}),
        ...(outcome.error ? { error: outcome.error } : {}),
        ...(outcome.diagnostic ? { diagnostic: outcome.diagnostic } : {}),
      },
      outcome.statusCode,
    );
  });

  app.post('/api/destination-groups', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = createDestinationGroupSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid destination group payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }
    const result = createDestinationGroup(runtime, parsed.data);
    if (!result.ok)
      return c.json({ ok: false, code: result.code, error: result.error }, result.status);
    return c.json({ ok: true, group: result.destination }, 201);
  });

  app.patch('/api/destination-groups/:id', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = updateDestinationGroupSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid destination group payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }
    const result = updateDestinationGroup(runtime, c.req.param('id'), parsed.data);
    if (!result.ok)
      return c.json({ ok: false, code: result.code, error: result.error }, result.status);
    return c.json({ ok: true, group: result.destination });
  });

  app.post('/api/bindings/:id/switch-provider', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = switchBindingProviderSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid switch provider payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }
    const outcome = await switchBindingProvider(runtime, c.req.param('id'), parsed.data);
    if (!outcome.ok) {
      return c.json(
        {
          ok: false,
          error: outcome.error,
          ...(outcome.diagnostic ? { diagnostic: outcome.diagnostic } : {}),
        },
        outcome.statusCode,
      );
    }
    return c.json(outcome, 200);
  });

  app.delete('/api/bindings/:id', (c) => {
    const id = c.req.param('id');
    const existing = runtime.db.db
      .select({ id: channelBindings.id })
      .from(channelBindings)
      .where(eq(channelBindings.id, id))
      .get();

    if (!existing) {
      return c.json({ ok: false, error: 'Channel binding not found' }, 404);
    }

    runtime.db.db.delete(channelBindings).where(eq(channelBindings.id, id)).run();
    return c.json({ ok: true, deletedId: id });
  });
}
