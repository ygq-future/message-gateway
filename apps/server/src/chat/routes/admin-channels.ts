import { parseJsonBody } from '@mg/shared';
import { eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { listChannelAliasRecords } from '../channel-summaries';
import { channelAliases } from '../db';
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
    return c.json({ ok: true, channels: listChannelAliasRecords(runtime) });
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
    const parsed = await parseJsonBody(c, createDestinationSchema, 'Invalid destination payload');
    if (!parsed.ok) return parsed.response;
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
    const parsed = await parseJsonBody(c, updateDestinationSchema, 'Invalid destination payload');
    if (!parsed.ok) return parsed.response;
    const result = updateDestination(runtime, c.req.param('id'), parsed.data);
    if (!result.ok)
      return c.json({ ok: false, code: result.code, error: result.error }, result.status);
    return c.json({ ok: true, destination: result.destination });
  });

  app.post('/destinations/:id/test', async (c) => {
    const parsed = await parseJsonBody(c, destinationTestPushSchema, 'Invalid test push payload', {
      allowEmpty: true,
    });
    if (!parsed.ok) return parsed.response;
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
    const parsed = await parseJsonBody(
      c,
      createDestinationGroupSchema,
      'Invalid destination group payload',
    );
    if (!parsed.ok) return parsed.response;
    const result = createDestinationGroup(runtime, parsed.data);
    if (!result.ok)
      return c.json({ ok: false, code: result.code, error: result.error }, result.status);
    return c.json({ ok: true, group: result.destination }, 201);
  });

  app.patch('/destination-groups/:id', async (c) => {
    const parsed = await parseJsonBody(
      c,
      updateDestinationGroupSchema,
      'Invalid destination group payload',
    );
    if (!parsed.ok) return parsed.response;
    const result = updateDestinationGroup(runtime, c.req.param('id'), parsed.data);
    if (!result.ok)
      return c.json({ ok: false, code: result.code, error: result.error }, result.status);
    return c.json({ ok: true, group: result.destination });
  });
}
