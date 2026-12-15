import { randomUUID } from 'node:crypto';
import {
  INTERNAL_REQUEST_ID_HEADER,
  channelAliasListResponseSchema,
  createPeerAuthMiddleware,
  pushDispatchRequestSchema,
  pushDispatchResponseSchema,
  pushProviderTypeSchema,
  pushTargetTypeSchema,
  type ChannelAliasSummary,
  type ChannelTargetSummary,
  type PushDispatchDeliveryReceipt,
  type PushProviderType,
} from '@mg/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { channelAliases, channelBindings, deliveryJobs, providerAccounts } from '../db';
import type { ChatGatewayRuntime } from '../runtime';

export function registerInternalRoutes(app: Hono, runtime: ChatGatewayRuntime): void {
  const requireBearer = createPeerAuthMiddleware({
    localToken: () => runtime.secrets.internalApiToken,
    expectedPeerIds: 'webhook-hub',
    realm: 'chat-gateway-internal',
  });

  app.use('/internal/v1/*', requireBearer);

  app.get('/internal/v1/channels', (c) => {
    const enabledAliases = runtime.db.db
      .select()
      .from(channelAliases)
      .where(eq(channelAliases.enabled, true))
      .orderBy(asc(channelAliases.alias))
      .all();

    const activeBindings = runtime.db.db
      .select({
        channelAliasId: channelBindings.channelAliasId,
        targetType: channelBindings.targetType,
        targetId: channelBindings.targetId,
        targetLabel: channelBindings.targetLabel,
        providerType: providerAccounts.providerType,
        accountName: providerAccounts.name,
      })
      .from(channelBindings)
      .innerJoin(providerAccounts, eq(channelBindings.providerAccountId, providerAccounts.id))
      .where(and(eq(channelBindings.enabled, true), eq(providerAccounts.enabled, true)))
      .orderBy(asc(channelBindings.createdAt), asc(channelBindings.id))
      .all();

    const bindingsByAlias = new Map<
      string,
      { count: number; providers: Set<PushProviderType>; targets: ChannelTargetSummary[] }
    >();
    for (const row of activeBindings) {
      const parsedType = pushProviderTypeSchema.safeParse(row.providerType);
      if (!parsedType.success) continue;
      const targetType = pushTargetTypeSchema.safeParse(row.targetType);
      if (!targetType.success) continue;
      let bucket = bindingsByAlias.get(row.channelAliasId);
      if (!bucket) {
        bucket = { count: 0, providers: new Set<PushProviderType>(), targets: [] };
        bindingsByAlias.set(row.channelAliasId, bucket);
      }
      bucket.count += 1;
      bucket.providers.add(parsedType.data);
      const label = row.targetLabel?.trim();
      bucket.targets.push({
        targetType: targetType.data,
        targetId: row.targetId,
        label: label && label.length > 0 ? label : null,
        providerType: parsedType.data,
        accountName: row.accountName,
      });
    }

    const channels: ChannelAliasSummary[] = enabledAliases.map((aliasRow) => {
      const bucket = bindingsByAlias.get(aliasRow.id);
      return {
        alias: aliasRow.alias,
        displayName: aliasRow.displayName,
        ...(aliasRow.description ? { description: aliasRow.description } : {}),
        enabled: aliasRow.enabled,
        bindingCount: bucket?.count ?? 0,
        providers: bucket ? Array.from(bucket.providers).sort() : [],
        targets: bucket?.targets ?? [],
      };
    });

    const payload = channelAliasListResponseSchema.parse({
      ok: true,
      channels,
    });
    return c.json(payload, 200);
  });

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
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
        400,
      );
    }

    const req = parsed.data;
    const aliasRow = runtime.db.db
      .select()
      .from(channelAliases)
      .where(eq(channelAliases.alias, req.channelAlias))
      .get();

    if (!aliasRow) {
      return c.json({ ok: false, error: `Channel alias "${req.channelAlias}" not found` }, 404);
    }
    if (!aliasRow.enabled) {
      return c.json({ ok: false, error: `Channel alias "${req.channelAlias}" is disabled` }, 409);
    }

    const activeBindings = runtime.db.db
      .select({
        bindingId: channelBindings.id,
        providerAccountId: channelBindings.providerAccountId,
        providerType: providerAccounts.providerType,
        targetType: channelBindings.targetType,
        targetId: channelBindings.targetId,
      })
      .from(channelBindings)
      .innerJoin(providerAccounts, eq(channelBindings.providerAccountId, providerAccounts.id))
      .where(
        and(
          eq(channelBindings.channelAliasId, aliasRow.id),
          eq(channelBindings.enabled, true),
          eq(providerAccounts.enabled, true),
        ),
      )
      .orderBy(asc(channelBindings.createdAt), asc(channelBindings.id))
      .all();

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

        const jobId = randomUUID();
        runtime.db.db
          .insert(deliveryJobs)
          .values({
            id: jobId,
            dispatchId: req.dispatchId,
            eventId: req.eventId ?? null,
            requestId,
            channelAliasId: aliasRow.id,
            channelAlias: aliasRow.alias,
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
      channel: aliasRow.alias,
      accepted: acceptedCount,
      deduplicated: deduplicatedCount,
    });

    if (acceptedCount > 0 && runtime.autoKickWorker) {
      runtime.worker.kick();
    }
    const response = pushDispatchResponseSchema.parse({
      ok: true,
      dispatchId: req.dispatchId,
      channelAlias: aliasRow.alias,
      acceptedCount,
      deduplicatedCount,
      deliveries,
    });
    return c.json(response, 202);
  });
}
