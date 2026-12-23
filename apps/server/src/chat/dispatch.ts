import { randomUUID } from 'node:crypto';
import {
  INTERNAL_REQUEST_ID_HEADER,
  pushDispatchRequestSchema,
  pushProviderTypeSchema,
  type PushDispatchDeliveryReceipt,
  type PushDispatchRequest,
  type PushDispatchResponse,
} from '@mg/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { channelAliases, channelBindings, deliveryJobs, providerAccounts } from './db';
import type { ChatGatewayRuntime } from './runtime';

export type PushDispatchResult =
  | { status: 202; data: PushDispatchResponse }
  | {
      status: 400 | 404 | 409;
      data: {
        ok: false;
        error: string;
        issues?: Array<{ path: string; message: string }>;
      };
    };

/**
 * In-process push dispatch used by the hub pipeline (and direct service tests). Deduplicates
 * physical targets across overlapping aliases/groups and enqueues durable delivery jobs.
 */
export function dispatchPush(
  runtime: ChatGatewayRuntime,
  rawBody: unknown,
  requestIdHeader?: string | null,
): PushDispatchResult {
  const parsed = pushDispatchRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      data: {
        ok: false,
        error: 'Invalid dispatch payload',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    };
  }

  const req: PushDispatchRequest = parsed.data;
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
    return {
      status: 404,
      data: { ok: false, error: `Channel alias "${req.channelAlias}" not found` },
    };
  }
  const enabledAliasRows = aliasRows.filter((row) => row.enabled);
  if (enabledAliasRows.length === 0) {
    return {
      status: 409,
      data: { ok: false, error: `Channel alias "${req.channelAlias}" is disabled` },
    };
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

  const seenPhysicalTargets = new Set<string>();
  const activeBindings: typeof rawActiveBindings = [];
  for (const binding of rawActiveBindings) {
    const physicalKey = `${binding.providerAccountId}\u0000${binding.targetType}\u0000${binding.targetId}`;
    if (seenPhysicalTargets.has(physicalKey)) continue;
    seenPhysicalTargets.add(physicalKey);
    activeBindings.push(binding);
  }

  const nowMs = runtime.now();
  const nowIso = new Date(nowMs).toISOString();
  const requestId = requestIdHeader?.trim() || null;
  const metadataJson = JSON.stringify(req.metadata);

  const { acceptedCount, deduplicatedCount, deliveries } = runtime.db.client.transaction(() => {
    let accepted = 0;
    let deduplicated = 0;
    const receipts: PushDispatchDeliveryReceipt[] = [];

    for (const binding of activeBindings) {
      const providerType = pushProviderTypeSchema.parse(binding.providerType);
      // Idempotency is per physical target (same bot + same object), not per alias binding row:
      // retries through an overlapping alias/group must not enqueue the same object twice.
      const existing = runtime.db.db
        .select({
          id: deliveryJobs.id,
          bindingId: deliveryJobs.bindingId,
          providerType: deliveryJobs.providerType,
        })
        .from(deliveryJobs)
        .where(
          and(
            eq(deliveryJobs.dispatchId, req.dispatchId),
            eq(deliveryJobs.providerAccountId, binding.providerAccountId),
            eq(deliveryJobs.targetType, binding.targetType),
            eq(deliveryJobs.targetId, binding.targetId),
          ),
        )
        .get();

      if (existing) {
        deduplicated += 1;
        receipts.push({
          bindingId: existing.bindingId,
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

    return { acceptedCount: accepted, deduplicatedCount: deduplicated, deliveries: receipts };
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
  const data: PushDispatchResponse = {
    ok: true,
    dispatchId: req.dispatchId,
    channelAlias: primaryAliasRow.alias,
    acceptedCount,
    deduplicatedCount,
    deliveries,
  };
  return { status: 202, data };
}

export { INTERNAL_REQUEST_ID_HEADER };
