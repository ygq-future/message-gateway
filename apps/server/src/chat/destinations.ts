import { randomUUID } from 'node:crypto';
import {
  pushFormatSchema,
  pushProviderTypeSchema,
  type ChannelAliasSummary,
  type PushProviderType,
  type PushTargetType,
} from '@mg/shared';
import { DEFAULT_PUSH } from '@mg/shared/defaults';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { PAYLOAD_LIMITS, RECORD_DEFAULTS } from './defaults';
import { channelAliases, channelBindings, providerAccounts } from './db';
import type { PushErrorDiagnostic } from './diagnostics';
import { providerTargetTypeSchema } from './providers';
import { executeProviderTestPush } from './providers/test-push';
import type { ChatGatewayRuntime } from './runtime';
import {
  classifyChannelKind,
  getChannelSummary,
  inferIsGroup,
  listChannelSummaries,
} from './channel-summaries';

export { classifyChannelKind, getChannelSummary, inferIsGroup, listChannelSummaries };
export { lookupGatewayDeliveries } from './deliveries';

const ALIAS_SLUG_RE = new RegExp(
  `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,${PAYLOAD_LIMITS.aliasSlugChars - 1}}$`,
);

export const createDestinationSchema = z.object({
  providerAccountId: z.string().trim().min(1),
  targetType: providerTargetTypeSchema,
  targetId: z.string().trim().min(1).max(PAYLOAD_LIMITS.targetIdChars),
  targetLabel: z.string().trim().max(PAYLOAD_LIMITS.targetLabelChars).nullable().optional(),
  chatKind: z.enum(['auto', 'private', 'group']).default('auto'),
  displayName: z.string().trim().min(1).max(PAYLOAD_LIMITS.displayNameChars).optional(),
  alias: z.string().trim().regex(ALIAS_SLUG_RE).optional(),
  enabled: z.boolean().default(RECORD_DEFAULTS.enabled),
  reuseExisting: z.boolean().default(false),
});
export type CreateDestinationInput = z.infer<typeof createDestinationSchema>;

export const updateDestinationSchema = z.object({
  displayName: z.string().trim().min(1).max(PAYLOAD_LIMITS.displayNameChars).optional(),
  targetLabel: z.string().trim().max(PAYLOAD_LIMITS.targetLabelChars).nullable().optional(),
  enabled: z.boolean().optional(),
});
export type UpdateDestinationInput = z.infer<typeof updateDestinationSchema>;

export const createDestinationGroupSchema = z.object({
  displayName: z.string().trim().min(1).max(PAYLOAD_LIMITS.displayNameChars),
  alias: z.string().trim().regex(ALIAS_SLUG_RE).optional(),
  description: z.string().trim().max(PAYLOAD_LIMITS.descriptionChars).nullable().optional(),
  enabled: z.boolean().default(RECORD_DEFAULTS.enabled),
  memberAliases: z.array(z.string().trim().min(1)).min(1).max(50),
});
export type CreateDestinationGroupInput = z.infer<typeof createDestinationGroupSchema>;

export const updateDestinationGroupSchema = z.object({
  displayName: z.string().trim().min(1).max(PAYLOAD_LIMITS.displayNameChars).optional(),
  description: z.string().trim().max(PAYLOAD_LIMITS.descriptionChars).nullable().optional(),
  enabled: z.boolean().optional(),
  memberAliases: z.array(z.string().trim().min(1)).min(1).max(50).optional(),
});
export type UpdateDestinationGroupInput = z.infer<typeof updateDestinationGroupSchema>;

export const destinationTestPushSchema = z.object({
  bindingId: z.string().trim().min(1).optional(),
  title: z.string().trim().max(PAYLOAD_LIMITS.testTitleChars).optional(),
  content: z.string().trim().min(1).max(PAYLOAD_LIMITS.testContentChars).optional(),
  format: pushFormatSchema.default(DEFAULT_PUSH.format),
});
export type DestinationTestPushInput = z.infer<typeof destinationTestPushSchema>;

function generateStableAlias(prefix: string, seed: string): string {
  const slug = seed
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const suffix = randomUUID().replace(/-/g, '').slice(0, 8);
  return `${prefix}-${slug || 'target'}-${suffix}`.slice(0, PAYLOAD_LIMITS.aliasSlugChars);
}

function defaultDisplayName(
  providerType: PushProviderType,
  targetType: PushTargetType,
  targetId: string,
  targetLabel: string | null | undefined,
  isGroup: boolean,
): string {
  if (targetLabel && targetLabel.trim().length > 0) return targetLabel.trim();
  const platform = providerType === 'qq_official' ? 'QQ' : 'Telegram';
  const kindLabel = isGroup
    ? '群聊'
    : targetType === 'c2c' || targetType === 'chat'
      ? '个人聊天'
      : targetType;
  const shortId = targetId.length > 12 ? `${targetId.slice(0, 6)}…${targetId.slice(-4)}` : targetId;
  return `${platform} ${kindLabel} (${shortId})`;
}

export type DestinationMutationResult =
  | { ok: true; destination: ChannelAliasSummary; reused?: boolean }
  | {
      ok: false;
      status: 400 | 404 | 409;
      code: string;
      error: string;
      existingDestination?: ChannelAliasSummary;
    };

export function createDestination(
  runtime: ChatGatewayRuntime,
  input: CreateDestinationInput,
): DestinationMutationResult {
  const account = runtime.db.db
    .select()
    .from(providerAccounts)
    .where(eq(providerAccounts.id, input.providerAccountId))
    .get();
  if (!account) {
    return {
      ok: false,
      status: 404,
      code: 'provider_not_found',
      error: 'Provider account not found',
    };
  }
  const providerType = pushProviderTypeSchema.parse(account.providerType);
  if (!runtime.providers.isTargetTypeSupported(providerType, input.targetType)) {
    return {
      ok: false,
      status: 400,
      code: 'unsupported_target',
      error: `Provider type "${providerType}" does not support targetType "${input.targetType}"`,
    };
  }

  // Prevent duplicate single-destination channels for the exact same physical binding.
  const existingMatches = runtime.db.db
    .select({
      channelId: channelAliases.id,
      alias: channelAliases.alias,
      kind: channelAliases.kind,
    })
    .from(channelBindings)
    .innerJoin(channelAliases, eq(channelBindings.channelAliasId, channelAliases.id))
    .where(
      and(
        eq(channelBindings.providerAccountId, input.providerAccountId),
        eq(channelBindings.targetType, input.targetType),
        eq(channelBindings.targetId, input.targetId),
      ),
    )
    .all();

  const existingDest =
    existingMatches.find((row) => row.kind === 'destination') ??
    existingMatches.find((row) => {
      if (row.kind !== 'auto') return false;
      const countRow = runtime.db.db
        .select({ count: sql<number>`count(*)` })
        .from(channelBindings)
        .where(eq(channelBindings.channelAliasId, row.channelId))
        .get();
      return Number(countRow?.count ?? 0) === 1;
    });

  if (existingDest) {
    const summary = getChannelSummary(runtime, existingDest.channelId);
    if (input.reuseExisting && summary) {
      return { ok: true, destination: summary, reused: true };
    }
    return {
      ok: false,
      status: 409,
      code: 'duplicate_destination',
      error: `Destination for this target already exists ("${summary?.displayName ?? existingDest.alias}")`,
      ...(summary ? { existingDestination: summary } : {}),
    };
  }

  const isGroup = inferIsGroup(providerType, input.targetType, input.targetId, input.chatKind);
  const resolvedChatKind =
    input.chatKind === 'auto' ? (isGroup ? 'group' : 'private') : input.chatKind;
  const displayName =
    input.displayName ??
    defaultDisplayName(providerType, input.targetType, input.targetId, input.targetLabel, isGroup);
  const alias =
    input.alias ??
    generateStableAlias(
      isGroup ? 'grp' : 'dest',
      `${providerType === 'qq_official' ? 'qq' : 'tg'}-${input.targetLabel ?? input.targetId}`,
    );

  const nowIso = new Date(runtime.now()).toISOString();
  const channelId = randomUUID();
  const bindingId = randomUUID();

  try {
    runtime.db.client.transaction(() => {
      runtime.db.db
        .insert(channelAliases)
        .values({
          id: channelId,
          alias,
          displayName,
          description: null,
          kind: 'destination',
          enabled: input.enabled,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      runtime.db.db
        .insert(channelBindings)
        .values({
          id: bindingId,
          channelAliasId: channelId,
          providerAccountId: input.providerAccountId,
          targetType: input.targetType,
          targetId: input.targetId,
          targetLabel: input.targetLabel ?? null,
          chatKind: resolvedChatKind,
          enabled: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
    })();
  } catch (err) {
    if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
      return {
        ok: false,
        status: 409,
        code: 'alias_conflict',
        error: `Channel alias "${alias}" already exists`,
      };
    }
    throw err;
  }

  const created = getChannelSummary(runtime, channelId);
  if (!created) throw new Error('Created destination could not be reloaded');
  return { ok: true, destination: created };
}

export function updateDestination(
  runtime: ChatGatewayRuntime,
  channelId: string,
  patch: UpdateDestinationInput,
): DestinationMutationResult {
  const existing = runtime.db.db
    .select()
    .from(channelAliases)
    .where(eq(channelAliases.id, channelId))
    .get();
  if (!existing) {
    return {
      ok: false,
      status: 404,
      code: 'destination_not_found',
      error: 'Destination not found',
    };
  }
  if (existing.kind === 'group') {
    return {
      ok: false,
      status: 400,
      code: 'invalid_channel_kind',
      error: 'Cannot update a destination group through the destination endpoint',
    };
  }
  const nextDisplayName = patch.displayName ?? existing.displayName;
  const nextEnabled = patch.enabled ?? existing.enabled;
  const aliasChanged = nextDisplayName !== existing.displayName || nextEnabled !== existing.enabled;
  const labelBindings =
    patch.targetLabel !== undefined
      ? runtime.db.db
          .select({ id: channelBindings.id, targetLabel: channelBindings.targetLabel })
          .from(channelBindings)
          .where(eq(channelBindings.channelAliasId, channelId))
          .all()
      : [];
  const labelChanged =
    patch.targetLabel !== undefined &&
    labelBindings.some((row) => row.targetLabel !== patch.targetLabel);

  if (aliasChanged || labelChanged) {
    const nowIso = new Date(runtime.now()).toISOString();
    runtime.db.client.transaction(() => {
      if (aliasChanged) {
        runtime.db.db
          .update(channelAliases)
          .set({
            displayName: nextDisplayName,
            enabled: nextEnabled,
            updatedAt: nowIso,
          })
          .where(eq(channelAliases.id, channelId))
          .run();
      }
      if (labelChanged && patch.targetLabel !== undefined) {
        for (const row of labelBindings) {
          if (row.targetLabel === patch.targetLabel) continue;
          runtime.db.db
            .update(channelBindings)
            .set({ targetLabel: patch.targetLabel, updatedAt: nowIso })
            .where(eq(channelBindings.id, row.id))
            .run();
        }
      }
    })();
  }

  const updated = getChannelSummary(runtime, channelId);
  if (!updated) throw new Error('Updated destination could not be reloaded');
  return { ok: true, destination: updated };
}

function resolveMemberBindings(
  runtime: ChatGatewayRuntime,
  memberAliases: readonly string[],
):
  | {
      ok: true;
      bindings: Array<{
        providerAccountId: string;
        targetType: string;
        targetId: string;
        targetLabel: string | null;
        chatKind: string;
      }>;
    }
  | { ok: false; status: 400 | 404; code: string; error: string } {
  const aliasRows = runtime.db.db
    .select({ id: channelAliases.id, alias: channelAliases.alias })
    .from(channelAliases)
    .where(inArray(channelAliases.alias, [...memberAliases]))
    .all();

  const foundAliases = new Set(aliasRows.map((row) => row.alias));
  const missing = memberAliases.filter((alias) => !foundAliases.has(alias));
  if (missing.length > 0) {
    return {
      ok: false,
      status: 404,
      code: 'member_not_found',
      error: `Member destination(s) not found: ${missing.join(', ')}`,
    };
  }

  const aliasIds = aliasRows.map((row) => row.id);
  const rawBindings = runtime.db.db
    .select()
    .from(channelBindings)
    .where(inArray(channelBindings.channelAliasId, aliasIds))
    .orderBy(asc(channelBindings.createdAt), asc(channelBindings.id))
    .all();

  const seenPhysical = new Set<string>();
  const deduped: Array<{
    providerAccountId: string;
    targetType: string;
    targetId: string;
    targetLabel: string | null;
    chatKind: string;
  }> = [];
  for (const row of rawBindings) {
    const key = `${row.providerAccountId}:${row.targetType}:${row.targetId}`;
    if (seenPhysical.has(key)) continue;
    seenPhysical.add(key);
    deduped.push({
      providerAccountId: row.providerAccountId,
      targetType: row.targetType,
      targetId: row.targetId,
      targetLabel: row.targetLabel,
      chatKind: row.chatKind,
    });
  }
  if (deduped.length === 0) {
    return {
      ok: false,
      status: 400,
      code: 'empty_members',
      error: 'Selected members contain no bindings',
    };
  }
  return { ok: true, bindings: deduped };
}

export function createDestinationGroup(
  runtime: ChatGatewayRuntime,
  input: CreateDestinationGroupInput,
): DestinationMutationResult {
  const resolved = resolveMemberBindings(runtime, input.memberAliases);
  if (!resolved.ok) return resolved;

  const channelId = randomUUID();
  const alias = input.alias ?? generateStableAlias('grp', input.displayName);
  const nowIso = new Date(runtime.now()).toISOString();

  try {
    runtime.db.client.transaction(() => {
      runtime.db.db
        .insert(channelAliases)
        .values({
          id: channelId,
          alias,
          displayName: input.displayName,
          description: input.description ?? null,
          kind: 'group',
          enabled: input.enabled,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      for (const member of resolved.bindings) {
        runtime.db.db
          .insert(channelBindings)
          .values({
            id: randomUUID(),
            channelAliasId: channelId,
            providerAccountId: member.providerAccountId,
            targetType: member.targetType,
            targetId: member.targetId,
            targetLabel: member.targetLabel,
            chatKind: member.chatKind,
            enabled: true,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
      }
    })();
  } catch (err) {
    if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
      return {
        ok: false,
        status: 409,
        code: 'alias_conflict',
        error: `Channel alias "${alias}" already exists`,
      };
    }
    throw err;
  }

  const created = getChannelSummary(runtime, channelId);
  if (!created) throw new Error('Created destination group could not be reloaded');
  return { ok: true, destination: created };
}

export function updateDestinationGroup(
  runtime: ChatGatewayRuntime,
  channelId: string,
  patch: UpdateDestinationGroupInput,
): DestinationMutationResult {
  const existing = runtime.db.db
    .select()
    .from(channelAliases)
    .where(eq(channelAliases.id, channelId))
    .get();
  if (!existing) {
    return {
      ok: false,
      status: 404,
      code: 'group_not_found',
      error: 'Destination group not found',
    };
  }
  if (existing.kind === 'destination') {
    return {
      ok: false,
      status: 400,
      code: 'invalid_channel_kind',
      error: 'Cannot update a single destination through the destination group endpoint',
    };
  }

  const resolved = patch.memberAliases
    ? resolveMemberBindings(runtime, patch.memberAliases)
    : undefined;
  if (resolved && !resolved.ok) return resolved;

  const nextDisplayName = patch.displayName ?? existing.displayName;
  const nextDescription =
    patch.description === undefined ? existing.description : patch.description;
  const nextEnabled = patch.enabled ?? existing.enabled;
  const aliasChanged =
    nextDisplayName !== existing.displayName ||
    nextDescription !== existing.description ||
    existing.kind !== 'group' ||
    nextEnabled !== existing.enabled;

  const currentBindings = resolved?.ok
    ? runtime.db.db
        .select()
        .from(channelBindings)
        .where(eq(channelBindings.channelAliasId, channelId))
        .all()
    : [];

  const bindingKey = (b: { providerAccountId: string; targetType: string; targetId: string }) =>
    `${b.providerAccountId}\0${b.targetType}\0${b.targetId}`;

  const toDelete: string[] = [];
  const toUpdate: Array<{ id: string; targetLabel: string | null; chatKind: string }> = [];
  const toInsert: Array<{
    providerAccountId: string;
    targetType: string;
    targetId: string;
    targetLabel: string | null;
    chatKind: string;
  }> = [];

  if (resolved && resolved.ok) {
    const existingByKey = new Map(currentBindings.map((row) => [bindingKey(row), row]));
    const desiredKeys = new Set<string>();
    for (const member of resolved.bindings) {
      const key = bindingKey(member);
      desiredKeys.add(key);
      const prev = existingByKey.get(key);
      if (!prev) {
        toInsert.push({
          providerAccountId: member.providerAccountId,
          targetType: member.targetType,
          targetId: member.targetId,
          targetLabel: member.targetLabel,
          chatKind: member.chatKind,
        });
      } else if (
        prev.targetLabel !== member.targetLabel ||
        prev.chatKind !== member.chatKind ||
        !prev.enabled
      ) {
        toUpdate.push({
          id: prev.id,
          targetLabel: member.targetLabel,
          chatKind: member.chatKind,
        });
      }
    }
    for (const row of currentBindings) {
      if (!desiredKeys.has(bindingKey(row))) toDelete.push(row.id);
    }
  }

  const bindingsChanged = toDelete.length > 0 || toUpdate.length > 0 || toInsert.length > 0;
  if (aliasChanged || bindingsChanged) {
    const nowIso = new Date(runtime.now()).toISOString();
    runtime.db.client.transaction(() => {
      if (aliasChanged) {
        runtime.db.db
          .update(channelAliases)
          .set({
            displayName: nextDisplayName,
            description: nextDescription,
            kind: 'group',
            enabled: nextEnabled,
            updatedAt: nowIso,
          })
          .where(eq(channelAliases.id, channelId))
          .run();
      }
      for (const id of toDelete) {
        runtime.db.db.delete(channelBindings).where(eq(channelBindings.id, id)).run();
      }
      for (const entry of toUpdate) {
        runtime.db.db
          .update(channelBindings)
          .set({
            targetLabel: entry.targetLabel,
            chatKind: entry.chatKind,
            enabled: true,
            updatedAt: nowIso,
          })
          .where(eq(channelBindings.id, entry.id))
          .run();
      }
      for (const member of toInsert) {
        runtime.db.db
          .insert(channelBindings)
          .values({
            id: randomUUID(),
            channelAliasId: channelId,
            providerAccountId: member.providerAccountId,
            targetType: member.targetType,
            targetId: member.targetId,
            targetLabel: member.targetLabel,
            chatKind: member.chatKind,
            enabled: true,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
      }
    })();
  }

  const updated = getChannelSummary(runtime, channelId);
  if (!updated) throw new Error('Updated destination group could not be reloaded');
  return { ok: true, destination: updated };
}

export async function sendDestinationTestPush(
  runtime: ChatGatewayRuntime,
  channelId: string,
  input: DestinationTestPushInput,
): Promise<{
  ok: boolean;
  statusCode: 200 | 400 | 404 | 502;
  delivered: boolean;
  latencyMs: number;
  bindingId?: string;
  error?: string;
  diagnostic?: PushErrorDiagnostic;
}> {
  const aliasRow = runtime.db.db
    .select()
    .from(channelAliases)
    .where(eq(channelAliases.id, channelId))
    .get();
  if (!aliasRow) {
    return {
      ok: false,
      statusCode: 404,
      delivered: false,
      latencyMs: 0,
      error: 'Destination not found',
    };
  }

  const bindings = runtime.db.db
    .select()
    .from(channelBindings)
    .where(eq(channelBindings.channelAliasId, channelId))
    .orderBy(asc(channelBindings.createdAt), asc(channelBindings.id))
    .all();

  const selected = input.bindingId
    ? bindings.find((b) => b.id === input.bindingId)
    : bindings.length === 1
      ? bindings[0]
      : undefined;

  if (!selected) {
    return {
      ok: false,
      statusCode: 400,
      delivered: false,
      latencyMs: 0,
      error:
        bindings.length === 0
          ? 'Destination has no bound target'
          : 'Specify bindingId when testing a group with multiple targets',
    };
  }

  const accountRow = runtime.db.db
    .select()
    .from(providerAccounts)
    .where(eq(providerAccounts.id, selected.providerAccountId))
    .get();
  if (!accountRow) {
    return {
      ok: false,
      statusCode: 404,
      delivered: false,
      latencyMs: 0,
      error: 'Bound provider account not found',
    };
  }

  const outcome = await executeProviderTestPush(runtime, accountRow, {
    targetType: providerTargetTypeSchema.parse(selected.targetType),
    targetId: selected.targetId,
    format: input.format,
    title: input.title,
    content: input.content,
    idPrefix: 'dest-test',
    metadata: { source: 'destination-test-push', channelAlias: aliasRow.alias },
    defaultContent: (accountName, timestamp) =>
      `通知接收位置测试成功。\n- 接收位置：${aliasRow.displayName}\n- 机器人：${accountName}\n- 时间：${timestamp}`,
  });

  return {
    ok: outcome.ok,
    statusCode: outcome.statusCode,
    delivered: outcome.delivered,
    latencyMs: outcome.latencyMs,
    bindingId: selected.id,
    ...(outcome.error !== undefined ? { error: outcome.error } : {}),
    ...(outcome.diagnostic !== undefined ? { diagnostic: outcome.diagnostic } : {}),
  };
}
