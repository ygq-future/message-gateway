import { randomUUID } from 'node:crypto';
import {
  INTERNAL_REQUEST_ID_HEADER,
  channelAliasListResponseSchema,
  createPeerAuthMiddleware,
  gatewayDeliveryLookupResponseSchema,
  pushDispatchRequestSchema,
  pushDispatchResponseSchema,
  pushProviderTypeSchema,
  type PushDispatchDeliveryReceipt,
} from '@mg/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import { channelAliases, channelBindings, deliveryJobs, providerAccounts } from '../db';
import {
  createDestination,
  createDestinationGroup,
  createDestinationGroupSchema,
  createDestinationSchema,
  destinationTestPushSchema,
  getGatewayOverviewSummary,
  listChannelSummaries,
  lookupGatewayDeliveries,
  sendDestinationTestPush,
  switchBindingProvider,
  switchBindingProviderSchema,
  updateDestination,
  updateDestinationGroup,
  updateDestinationGroupSchema,
  updateDestinationSchema,
} from '../destinations';
import {
  createBindingSessionSchema,
  createProviderAccountRecord,
  createProviderAccountSchema,
  formatServiceIssues,
  listProviderAccountSummaries,
  startBindingSessionRecord,
  verifyDraftProviderSchema,
  verifyProviderCredentialsRecord,
} from '../providers/account-service';
import type { ChatGatewayRuntime } from '../runtime';

async function readJsonBody(c: Context): Promise<{ ok: true; data: unknown } | { ok: false }> {
  try {
    return { ok: true, data: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

export function registerInternalRoutes(app: Hono, runtime: ChatGatewayRuntime): void {
  const requireBearer = createPeerAuthMiddleware({
    localToken: () => runtime.secrets.internalApiToken,
    expectedPeerIds: 'webhook-hub',
    realm: 'chat-gateway-internal',
  });

  app.use('/internal/v1/*', requireBearer);

  app.get('/internal/v1/channels', (c) => {
    const includeDisabled = ['1', 'true', 'yes'].includes(
      (c.req.query('includeDisabled') ?? '').toLowerCase(),
    );
    const detailed =
      includeDisabled || ['1', 'true', 'yes'].includes((c.req.query('detail') ?? '').toLowerCase());
    const channels = listChannelSummaries(runtime, { includeDisabled, detailed });
    const payload = channelAliasListResponseSchema.parse({
      ok: true,
      channels,
    });
    return c.json(payload, 200);
  });

  app.get('/internal/v1/destinations', (c) => {
    const destinations = listChannelSummaries(runtime, { includeDisabled: true, detailed: true });
    return c.json({ ok: true, destinations }, 200);
  });

  app.get('/internal/v1/overview', (c) => {
    return c.json(getGatewayOverviewSummary(runtime), 200);
  });

  // ---------------------------------------------------------------------------
  // Internal Provider Accounts & Binding Sessions (for Hub inline destination flow)
  // ---------------------------------------------------------------------------
  app.get('/internal/v1/providers', (c) => {
    const typeParam = c.req.query('providerType');
    let providerType: z.infer<typeof pushProviderTypeSchema> | undefined;
    if (typeParam) {
      const parsed = pushProviderTypeSchema.safeParse(typeParam);
      if (!parsed.success || !runtime.providers.has(parsed.data)) {
        return c.json({ ok: false, error: `Unsupported providerType "${typeParam}"` }, 400);
      }
      providerType = parsed.data;
    }
    return c.json({
      ok: true,
      accounts: listProviderAccountSummaries(runtime, providerType ? { providerType } : undefined),
    });
  });

  app.post('/internal/v1/providers', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    const parsed = createProviderAccountSchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid provider account payload',
          issues: formatServiceIssues(parsed.error),
        },
        400,
      );
    }
    const created = createProviderAccountRecord(runtime, parsed.data);
    if (!created.ok) {
      return c.json(
        { ok: false, error: created.error, ...(created.issues ? { issues: created.issues } : {}) },
        created.status,
      );
    }
    return c.json({ ok: true, account: created.account }, 201);
  });

  app.post('/internal/v1/providers/verify', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    const parsed = verifyDraftProviderSchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid credential verification payload',
          issues: formatServiceIssues(parsed.error),
        },
        400,
      );
    }
    const res = await verifyProviderCredentialsRecord(runtime, parsed.data);
    return c.json(res.body, res.status);
  });

  app.post('/internal/v1/binding-sessions', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    const parsed = createBindingSessionSchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid binding session request payload',
          issues: formatServiceIssues(parsed.error),
        },
        400,
      );
    }
    const started = startBindingSessionRecord(runtime, parsed.data);
    if (!started.ok) {
      return c.json(
        {
          ok: false,
          error: started.error,
          ...(started.diagnostic ? { diagnostic: started.diagnostic } : {}),
        },
        started.status,
      );
    }
    return c.json({ ok: true, session: started.session }, 201);
  });

  app.get('/internal/v1/binding-sessions/:id', (c) => {
    const session = runtime.bindingSessions.getSession(c.req.param('id'));
    if (!session) return c.json({ ok: false, error: 'Binding session not found' }, 404);
    return c.json({ ok: true, session });
  });

  app.delete('/internal/v1/binding-sessions/:id', (c) => {
    const session = runtime.bindingSessions.cancelSession(c.req.param('id'));
    if (!session) return c.json({ ok: false, error: 'Binding session not found' }, 404);
    return c.json({ ok: true, session });
  });

  // ---------------------------------------------------------------------------
  // Internal Destinations & Groups Management
  // ---------------------------------------------------------------------------
  app.post('/internal/v1/destinations', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    const parsed = createDestinationSchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid destination payload',
          issues: formatServiceIssues(parsed.error),
        },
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

  app.patch('/internal/v1/destinations/:id', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    const parsed = updateDestinationSchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid destination payload',
          issues: formatServiceIssues(parsed.error),
        },
        400,
      );
    }
    const result = updateDestination(runtime, c.req.param('id'), parsed.data);
    if (!result.ok)
      return c.json({ ok: false, code: result.code, error: result.error }, result.status);
    return c.json({ ok: true, destination: result.destination });
  });

  app.delete('/internal/v1/destinations/:id', (c) => {
    const id = c.req.param('id');
    const existing = runtime.db.db
      .select({ id: channelAliases.id })
      .from(channelAliases)
      .where(eq(channelAliases.id, id))
      .get();
    if (!existing) return c.json({ ok: false, error: 'Destination not found' }, 404);
    runtime.db.db.delete(channelAliases).where(eq(channelAliases.id, id)).run();
    return c.json({ ok: true, deletedId: id });
  });

  app.post('/internal/v1/destinations/:id/test', async (c) => {
    let raw: unknown = {};
    const text = await c.req.text();
    if (text.trim().length > 0) {
      try {
        raw = JSON.parse(text);
      } catch {
        return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
      }
    }
    const parsed = destinationTestPushSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid test push payload',
          issues: formatServiceIssues(parsed.error),
        },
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

  app.post('/internal/v1/destination-groups', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    const parsed = createDestinationGroupSchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid destination group payload',
          issues: formatServiceIssues(parsed.error),
        },
        400,
      );
    }
    const result = createDestinationGroup(runtime, parsed.data);
    if (!result.ok)
      return c.json({ ok: false, code: result.code, error: result.error }, result.status);
    return c.json({ ok: true, group: result.destination }, 201);
  });

  app.patch('/internal/v1/destination-groups/:id', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    const parsed = updateDestinationGroupSchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid destination group payload',
          issues: formatServiceIssues(parsed.error),
        },
        400,
      );
    }
    const result = updateDestinationGroup(runtime, c.req.param('id'), parsed.data);
    if (!result.ok)
      return c.json({ ok: false, code: result.code, error: result.error }, result.status);
    return c.json({ ok: true, group: result.destination });
  });

  app.post('/internal/v1/bindings/:id/switch-provider', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    const parsed = switchBindingProviderSchema.safeParse(body.data);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid switch provider payload',
          issues: formatServiceIssues(parsed.error),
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

  // ---------------------------------------------------------------------------
  // Internal Delivery Status Correlation & Retry
  // ---------------------------------------------------------------------------
  app.get('/internal/v1/deliveries', (c) => {
    const dispatchIds = (c.req.query('dispatchIds') ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    const eventIds = (c.req.query('eventIds') ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    const deliveries = lookupGatewayDeliveries(runtime, { dispatchIds, eventIds });
    return c.json(gatewayDeliveryLookupResponseSchema.parse({ ok: true, deliveries }), 200);
  });

  app.post('/internal/v1/deliveries/:id/retry', (c) => {
    const outcome = runtime.worker.redriveJob(c.req.param('id'));
    if (!outcome.ok) {
      if (outcome.reason === 'not_found') {
        return c.json({ ok: false, error: 'Delivery job not found' }, 404);
      }
      return c.json(
        {
          ok: false,
          error: `Delivery job in status "${outcome.currentStatus ?? 'unknown'}" cannot be retried`,
        },
        409,
      );
    }
    return c.json({ ok: true, delivery: outcome.job }, 200);
  });

  // ---------------------------------------------------------------------------
  // Internal Push Dispatch (with physical-binding deduplication across aliases/groups)
  // ---------------------------------------------------------------------------
  app.post('/internal/v1/dispatch', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = pushDispatchRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid dispatch payload',
          issues: formatServiceIssues(parsed.error),
        },
        400,
      );
    }

    const req = parsed.data;
    const requestedAliases = Array.from(
      new Set(
        (req.channelAliases && req.channelAliases.length > 0
          ? req.channelAliases
          : [req.channelAlias]
        ).map((a) => a.trim()),
      ),
    );

    const aliasRows = runtime.db.db
      .select()
      .from(channelAliases)
      .where(inArray(channelAliases.alias, requestedAliases))
      .all();

    if (aliasRows.length === 0) {
      return c.json({ ok: false, error: `Channel alias "${req.channelAlias}" not found` }, 404);
    }
    const enabledAliasRows = aliasRows.filter((row) => row.enabled);
    if (enabledAliasRows.length === 0) {
      return c.json({ ok: false, error: `Channel alias "${req.channelAlias}" is disabled` }, 409);
    }

    const aliasById = new Map(enabledAliasRows.map((row) => [row.id, row]));
    const primaryAliasRow = aliasById.get(enabledAliasRows[0]!.id)!;

    const rawActiveBindings = runtime.db.db
      .select({
        bindingId: channelBindings.id,
        channelAliasId: channelBindings.channelAliasId,
        providerAccountId: channelBindings.providerAccountId,
        providerType: providerAccounts.providerType,
        targetType: channelBindings.targetType,
        targetId: channelBindings.targetId,
      })
      .from(channelBindings)
      .innerJoin(providerAccounts, eq(channelBindings.providerAccountId, providerAccounts.id))
      .where(
        and(
          inArray(
            channelBindings.channelAliasId,
            enabledAliasRows.map((row) => row.id),
          ),
          eq(channelBindings.enabled, true),
          eq(providerAccounts.enabled, true),
        ),
      )
      .orderBy(asc(channelBindings.createdAt), asc(channelBindings.id))
      .all();

    // Deduplicate physical targets within a single notification dispatch so overlapping
    // destination + group selections deliver at most once per physical target.
    const seenPhysicalTargets = new Set<string>();
    const activeBindings: typeof rawActiveBindings = [];
    for (const binding of rawActiveBindings) {
      const physicalKey = `${binding.providerAccountId}:${binding.targetType}:${binding.targetId}`;
      if (seenPhysicalTargets.has(physicalKey)) continue;
      seenPhysicalTargets.add(physicalKey);
      activeBindings.push(binding);
    }

    const nowMs = runtime.now();
    const nowIso = new Date(nowMs).toISOString();
    const requestId = c.req.header(INTERNAL_REQUEST_ID_HEADER)?.trim() || null;
    const metadataJson = JSON.stringify(req.metadata);

    const { acceptedCount, deduplicatedCount, deliveries } = runtime.db.client.transaction(() => {
      let accepted = 0;
      let deduplicated = 0;
      const receipts: PushDispatchDeliveryReceipt[] = [];

      for (const binding of activeBindings) {
        const providerType = pushProviderTypeSchema.parse(binding.providerType);
        const existing = runtime.db.db
          .select({ id: deliveryJobs.id, providerType: deliveryJobs.providerType })
          .from(deliveryJobs)
          .where(
            and(
              eq(deliveryJobs.dispatchId, req.dispatchId),
              eq(deliveryJobs.bindingId, binding.bindingId),
            ),
          )
          .get();

        if (existing) {
          deduplicated += 1;
          receipts.push({
            bindingId: binding.bindingId,
            deliveryJobId: existing.id,
            providerType: pushProviderTypeSchema.parse(existing.providerType),
            status: 'deduplicated',
          });
          continue;
        }

        const bindingAlias = aliasById.get(binding.channelAliasId) ?? primaryAliasRow;
        const jobId = randomUUID();
        runtime.db.db
          .insert(deliveryJobs)
          .values({
            id: jobId,
            dispatchId: req.dispatchId,
            eventId: req.eventId ?? null,
            requestId,
            channelAliasId: bindingAlias.id,
            channelAlias: bindingAlias.alias,
            bindingId: binding.bindingId,
            providerAccountId: binding.providerAccountId,
            providerType,
            targetType: binding.targetType,
            targetId: binding.targetId,
            title: req.title ?? null,
            content: req.content,
            format: req.format,
            urgency: req.urgency,
            metadataJson,
            status: 'pending',
            attemptCount: 0,
            maxAttempts: runtime.worker.maxAttempts,
            nextAttemptAt: nowMs,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();

        accepted += 1;
        receipts.push({
          bindingId: binding.bindingId,
          deliveryJobId: jobId,
          providerType,
          status: 'queued',
        });
      }

      return {
        acceptedCount: accepted,
        deduplicatedCount: deduplicated,
        deliveries: receipts,
      };
    })();

    runtime.logger.debug('dispatch', 'Accepted internal dispatch', {
      dispatchId: req.dispatchId,
      channel: primaryAliasRow.alias,
      accepted: acceptedCount,
      deduplicated: deduplicatedCount,
    });

    if (acceptedCount > 0 && runtime.autoKickWorker) {
      runtime.worker.kick();
    }
    const response = pushDispatchResponseSchema.parse({
      ok: true,
      dispatchId: req.dispatchId,
      channelAlias: primaryAliasRow.alias,
      acceptedCount,
      deduplicatedCount,
      deliveries,
    });
    return c.json(response, 202);
  });
}
