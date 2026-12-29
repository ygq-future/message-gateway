import {
  deliveryJobStatusSchema,
  pushProviderTypeSchema,
  pushTargetTypeSchema,
  type GatewayDeliveryStatusItem,
} from '@mg/shared';
import { asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { channelBindings, deliveryJobs, providerAccounts } from './db';
import type { ChatGatewayRuntime } from './runtime';

export function readDeliveryJobs(runtime: ChatGatewayRuntime, ids: string[]) {
  if (!ids.length) return [];
  return (
    runtime.db.db
      .select()
      .from(deliveryJobs)
      // A single event may fan out to many bindings. Keep the parameter count independent of fan-out.
      .where(inArray(deliveryJobs.id, sql`(SELECT value FROM json_each(${JSON.stringify(ids)}))`))
      .orderBy(desc(deliveryJobs.createdAt), desc(deliveryJobs.id))
      .all()
  );
}

export function lookupGatewayDeliveries(
  runtime: ChatGatewayRuntime,
  params: { dispatchIds?: string[]; eventIds?: string[]; limit?: number },
): GatewayDeliveryStatusItem[] {
  const dispatchIds = (params.dispatchIds ?? []).filter((id) => id.trim().length > 0);
  const eventIds = (params.eventIds ?? []).filter((id) => id.trim().length > 0);
  if (dispatchIds.length === 0 && eventIds.length === 0) return [];

  const conditions = [];
  if (dispatchIds.length > 0) conditions.push(inArray(deliveryJobs.dispatchId, dispatchIds));
  if (eventIds.length > 0) conditions.push(inArray(deliveryJobs.eventId, eventIds));

  const rows = runtime.db.db
    .select({
      id: deliveryJobs.id,
      dispatchId: deliveryJobs.dispatchId,
      eventId: deliveryJobs.eventId,
      channelAlias: deliveryJobs.channelAlias,
      bindingId: deliveryJobs.bindingId,
      providerAccountId: deliveryJobs.providerAccountId,
      providerAccountName: providerAccounts.name,
      providerType: deliveryJobs.providerType,
      targetType: deliveryJobs.targetType,
      targetId: deliveryJobs.targetId,
      targetLabel: channelBindings.targetLabel,
      status: deliveryJobs.status,
      attemptCount: deliveryJobs.attemptCount,
      maxAttempts: deliveryJobs.maxAttempts,
      nextAttemptAt: deliveryJobs.nextAttemptAt,
      lastError: deliveryJobs.lastError,
      lastErrorCode: deliveryJobs.lastErrorCode,
      createdAt: deliveryJobs.createdAt,
      updatedAt: deliveryJobs.updatedAt,
      deliveredAt: deliveryJobs.deliveredAt,
      lastAttemptStartedAt: deliveryJobs.lastAttemptStartedAt,
      lastAttemptDurationMs: deliveryJobs.lastAttemptDurationMs,
      queueWaitMs: deliveryJobs.queueWaitMs,
      totalDurationMs: deliveryJobs.totalDurationMs,
    })
    .from(deliveryJobs)
    .leftJoin(providerAccounts, eq(deliveryJobs.providerAccountId, providerAccounts.id))
    .leftJoin(channelBindings, eq(deliveryJobs.bindingId, channelBindings.id))
    .where(conditions.length === 1 ? conditions[0] : sql`(${conditions[0]} OR ${conditions[1]})`)
    .orderBy(desc(deliveryJobs.createdAt), asc(deliveryJobs.id))
    .limit(params.limit ?? 200)
    .all();

  return rows.map((row) => ({
    id: row.id,
    dispatchId: row.dispatchId,
    eventId: row.eventId,
    channelAlias: row.channelAlias,
    bindingId: row.bindingId,
    providerAccountId: row.providerAccountId,
    providerAccountName: row.providerAccountName ?? null,
    providerType: pushProviderTypeSchema.parse(row.providerType),
    targetType: pushTargetTypeSchema.parse(row.targetType),
    targetId: row.targetId,
    targetLabel: row.targetLabel ?? null,
    status: deliveryJobStatusSchema.parse(row.status),
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    nextAttemptAt: row.nextAttemptAt,
    lastError: row.lastError,
    lastErrorCode: row.lastErrorCode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deliveredAt: row.deliveredAt,
    lastAttemptStartedAt: row.lastAttemptStartedAt,
    lastAttemptDurationMs: row.lastAttemptDurationMs,
    queueWaitMs: row.queueWaitMs,
    totalDurationMs: row.totalDurationMs,
  }));
}
