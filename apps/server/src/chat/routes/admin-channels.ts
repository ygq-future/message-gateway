import { formatZodIssues, readJsonBody } from '@mg/shared';
import { asc, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { channelAliases, channelBindings, providerAccounts } from '../db';
import {
  createDestination,
  createDestinationGroup,
  createDestinationGroupSchema,
  createDestinationSchema,
  destinationTestPushSchema,
  listChannelSummaries,
  sendDestinationTestPush,
  updateDestination,
  updateDestinationGroup,
  updateDestinationGroupSchema,
  updateDestinationSchema,
} from '../destinations';
import type { ChatGatewayRuntime } from '../runtime';

export function registerAdminChannelRoutes(app: Hono, runtime: ChatGatewayRuntime): void {
  // ---------------------------------------------------------------------------
  // Channel Aliases (read/delete retained for console filter & legacy removal)
  // ---------------------------------------------------------------------------
  app.get('/channels', (c) => {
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

  app.delete('/channels/:id', (c) => {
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
  // Destinations & Destination Groups
  // ---------------------------------------------------------------------------
  app.get('/destinations', (c) => {
    const channels = listChannelSummaries(runtime, { includeDisabled: true, detailed: true });
    return c.json({ ok: true, destinations: channels, stale: false });
  });

  app.post('/destinations', async (c) => {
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

  app.patch('/destinations/:id', async (c) => {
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

  app.post('/destinations/:id/test', async (c) => {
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

  app.post('/destination-groups', async (c) => {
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

  app.patch('/destination-groups/:id', async (c) => {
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
}
