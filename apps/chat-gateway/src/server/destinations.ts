import { randomUUID } from 'node:crypto';
import {
  pushFormatSchema,
  pushProviderTypeSchema,
  pushTargetTypeSchema,
  type ChannelAliasSummary,
  type ChannelKind,
  type ChannelStatus,
  type ChannelTargetSummary,
  type GatewayDeliveryStatusItem,
  type GatewayOverviewSummary,
  type PushProviderType,
  type PushTargetType,
  type TargetBindingStatus,
} from '@mg/shared';
import { DEFAULT_PUSH } from '@mg/shared/defaults';
import { and, asc, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { PAYLOAD_LIMITS, QUOTA_DEFAULTS, RECORD_DEFAULTS, TEST_PUSH_DEFAULTS } from '../defaults';
import {
  channelAliases,
  channelBindings,
  deliveryJobs,
  formatChinaQuotaDate,
  providerAccounts,
  quotaCounters,
  readGatewaySettings,
} from './db';
import { translateProviderError, type PushErrorDiagnostic } from './diagnostics';
import { providerTargetTypeSchema, resolveProviderProxyUrl } from './providers';
import type { ChatGatewayRuntime } from './runtime';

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

export const switchBindingProviderSchema = z.object({
  newProviderAccountId: z.string().trim().min(1),
  targetType: providerTargetTypeSchema.optional(),
  targetId: z.string().trim().min(1).max(PAYLOAD_LIMITS.targetIdChars).optional(),
  targetLabel: z.string().trim().max(PAYLOAD_LIMITS.targetLabelChars).nullable().optional(),
  chatKind: z.enum(['auto', 'private', 'group']).optional(),
  dryRun: z.boolean().default(false),
  sendTestMessage: z.boolean().default(true),
});
export type SwitchBindingProviderInput = z.infer<typeof switchBindingProviderSchema>;

export const destinationTestPushSchema = z.object({
  bindingId: z.string().trim().min(1).optional(),
  title: z.string().trim().max(PAYLOAD_LIMITS.testTitleChars).optional(),
  content: z.string().trim().min(1).max(PAYLOAD_LIMITS.testContentChars).optional(),
  format: pushFormatSchema.default(DEFAULT_PUSH.format),
});
export type DestinationTestPushInput = z.infer<typeof destinationTestPushSchema>;

export function inferIsGroup(
  providerType: PushProviderType,
  targetType: PushTargetType,
  targetId: string,
  chatKind?: string | null,
): boolean {
  if (chatKind === 'group') return true;
  if (chatKind === 'private') return false;
  if (targetType === 'group') return true;
  if (targetType === 'c2c') return false;
  return providerType === 'telegram' && targetId.trim().startsWith('-');
}

export function classifyChannelKind(rowKind: string, totalBindings: number): ChannelKind {
  if (rowKind === 'destination') return 'destination';
  if (rowKind === 'group') return 'group';
  if (totalBindings === 0) return 'empty';
  return totalBindings === 1 ? 'destination' : 'group';
}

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
  const platform =
    providerType === 'qq_official' ? 'QQ' : providerType === 'telegram' ? 'Telegram' : 'OneBot';
  const kindLabel = isGroup
    ? '群聊'
    : targetType === 'c2c' || targetType === 'chat'
      ? '个人聊天'
      : targetType;
  const shortId = targetId.length > 12 ? `${targetId.slice(0, 6)}…${targetId.slice(-4)}` : targetId;
  return `${platform} ${kindLabel} (${shortId})`;
}

export function listChannelSummaries(
  runtime: ChatGatewayRuntime,
  options?: { includeDisabled?: boolean; detailed?: boolean },
): ChannelAliasSummary[] {
  const includeDisabled = options?.includeDisabled ?? false;
  const detailed = options?.detailed ?? includeDisabled;
  const aliasRows = includeDisabled
    ? runtime.db.db.select().from(channelAliases).orderBy(asc(channelAliases.alias)).all()
    : runtime.db.db
        .select()
        .from(channelAliases)
        .where(eq(channelAliases.enabled, true))
        .orderBy(asc(channelAliases.alias))
        .all();

  const bindingRows = runtime.db.db
    .select({
      bindingId: channelBindings.id,
      channelAliasId: channelBindings.channelAliasId,
      providerAccountId: channelBindings.providerAccountId,
      targetType: channelBindings.targetType,
      targetId: channelBindings.targetId,
      targetLabel: channelBindings.targetLabel,
      chatKind: channelBindings.chatKind,
      bindingEnabled: channelBindings.enabled,
      providerType: providerAccounts.providerType,
      accountName: providerAccounts.name,
      providerEnabled: providerAccounts.enabled,
    })
    .from(channelBindings)
    .innerJoin(providerAccounts, eq(channelBindings.providerAccountId, providerAccounts.id))
    .orderBy(asc(channelBindings.createdAt), asc(channelBindings.id))
    .all();

  const byAlias = new Map<string, typeof bindingRows>();
  for (const row of bindingRows) {
    const list = byAlias.get(row.channelAliasId) ?? [];
    list.push(row);
    byAlias.set(row.channelAliasId, list);
  }

  return aliasRows.map((aliasRow) => {
    const rows = byAlias.get(aliasRow.id) ?? [];
    const allTargets: ChannelTargetSummary[] = [];
    const activeTargets: ChannelTargetSummary[] = [];
    const activeProviders = new Set<PushProviderType>();

    for (const row of rows) {
      const parsedProvider = pushProviderTypeSchema.safeParse(row.providerType);
      const parsedTarget = pushTargetTypeSchema.safeParse(row.targetType);
      if (!parsedProvider.success || !parsedTarget.success) continue;
      const supported = runtime.providers.isTargetTypeSupported(
        parsedProvider.data,
        parsedTarget.data,
      );
      const isGroup = inferIsGroup(
        parsedProvider.data,
        parsedTarget.data,
        row.targetId,
        row.chatKind,
      );
      const targetStatus: TargetBindingStatus = !supported
        ? 'invalid'
        : !row.providerEnabled
          ? 'provider_disabled'
          : !row.bindingEnabled
            ? 'disabled'
            : 'active';
      const label = row.targetLabel?.trim();
      const summary: ChannelTargetSummary = detailed
        ? {
            bindingId: row.bindingId,
            providerAccountId: row.providerAccountId,
            targetType: parsedTarget.data,
            targetId: row.targetId,
            label: label && label.length > 0 ? label : null,
            providerType: parsedProvider.data,
            accountName: row.accountName,
            isGroup,
            enabled: row.bindingEnabled,
            providerEnabled: row.providerEnabled,
            status: targetStatus,
          }
        : {
            targetType: parsedTarget.data,
            targetId: row.targetId,
            label: label && label.length > 0 ? label : null,
            providerType: parsedProvider.data,
            accountName: row.accountName,
          };
      allTargets.push(summary);
      if (targetStatus === 'active') {
        activeTargets.push(summary);
        activeProviders.add(parsedProvider.data);
      }
    }

    const kind = classifyChannelKind(aliasRow.kind, allTargets.length);
    const hasGroupTarget = allTargets.some((t) => t.isGroup === true);
    let status: ChannelStatus;
    if (!aliasRow.enabled) {
      status = 'disabled';
    } else if (allTargets.length === 0) {
      status = 'empty';
    } else if (activeTargets.length === 0) {
      status = 'invalid';
    } else {
      status = 'active';
    }

    return {
      id: aliasRow.id,
      alias: aliasRow.alias,
      displayName: aliasRow.displayName,
      ...(aliasRow.description ? { description: aliasRow.description } : {}),
      enabled: aliasRow.enabled,
      bindingCount: activeTargets.length,
      activeBindingCount: activeTargets.length,
      providers: Array.from(activeProviders).sort(),
      kind,
      hasGroupTarget,
      status,
      targets: activeTargets,
      ...(includeDisabled ? { allTargets } : {}),
    };
  });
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
    const summary = listChannelSummaries(runtime, { includeDisabled: true }).find(
      (item) => item.id === existingDest.channelId,
    );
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

  const created = listChannelSummaries(runtime, { includeDisabled: true }).find(
    (item) => item.id === channelId,
  );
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
  const nowIso = new Date(runtime.now()).toISOString();
  runtime.db.client.transaction(() => {
    runtime.db.db
      .update(channelAliases)
      .set({
        displayName: patch.displayName ?? existing.displayName,
        enabled: patch.enabled ?? existing.enabled,
        updatedAt: nowIso,
      })
      .where(eq(channelAliases.id, channelId))
      .run();
    if (patch.targetLabel !== undefined) {
      runtime.db.db
        .update(channelBindings)
        .set({ targetLabel: patch.targetLabel, updatedAt: nowIso })
        .where(eq(channelBindings.channelAliasId, channelId))
        .run();
    }
  })();

  const updated = listChannelSummaries(runtime, { includeDisabled: true }).find(
    (item) => item.id === channelId,
  );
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

  const created = listChannelSummaries(runtime, { includeDisabled: true }).find(
    (item) => item.id === channelId,
  );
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

  const resolved = patch.memberAliases
    ? resolveMemberBindings(runtime, patch.memberAliases)
    : undefined;
  if (resolved && !resolved.ok) return resolved;

  const nowIso = new Date(runtime.now()).toISOString();
  runtime.db.client.transaction(() => {
    runtime.db.db
      .update(channelAliases)
      .set({
        displayName: patch.displayName ?? existing.displayName,
        description: patch.description === undefined ? existing.description : patch.description,
        kind: 'group',
        enabled: patch.enabled ?? existing.enabled,
        updatedAt: nowIso,
      })
      .where(eq(channelAliases.id, channelId))
      .run();

    if (resolved && resolved.ok) {
      runtime.db.db
        .delete(channelBindings)
        .where(eq(channelBindings.channelAliasId, channelId))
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
    }
  })();

  const updated = listChannelSummaries(runtime, { includeDisabled: true }).find(
    (item) => item.id === channelId,
  );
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

  const decoded = runtime.providers.decodeAccountRow(accountRow, runtime.secrets.encryptKey);
  const targetType = providerTargetTypeSchema.parse(selected.targetType);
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
    return {
      ok: false,
      statusCode: 400,
      delivered: false,
      latencyMs: 0,
      bindingId: selected.id,
      error: diagnostic.rawMessage,
      diagnostic,
    };
  }

  const timestamp = new Date(runtime.now()).toISOString();
  const title = input.title ?? TEST_PUSH_DEFAULTS.title;
  const content =
    input.content ??
    `通知接收位置测试成功。\n- 接收位置：${aliasRow.displayName}\n- 机器人：${decoded.name}\n- 时间：${timestamp}`;

  const startedAt = runtime.now();
  try {
    await runtime.providers.send({
      account: decoded,
      targetType,
      targetId: selected.targetId,
      message: {
        dispatchId: `dest-test-${randomUUID()}`,
        deliveryJobId: `dest-test-job-${randomUUID()}`,
        title,
        content,
        format: input.format,
        urgency: DEFAULT_PUSH.urgency,
        metadata: { source: 'destination-test-push', channelAlias: aliasRow.alias },
      },
      proxyUrl: effectiveProxy,
      settings,
      signal: AbortSignal.timeout(settings.httpTimeoutMs),
    });
    return {
      ok: true,
      statusCode: 200,
      delivered: true,
      latencyMs: Math.max(0, runtime.now() - startedAt),
      bindingId: selected.id,
    };
  } catch (err) {
    const diagnostic = translateProviderError(decoded.providerType, err);
    return {
      ok: false,
      statusCode: 502,
      delivered: false,
      latencyMs: Math.max(0, runtime.now() - startedAt),
      bindingId: selected.id,
      error: diagnostic.rawMessage,
      diagnostic,
    };
  }
}

export async function switchBindingProvider(
  runtime: ChatGatewayRuntime,
  bindingId: string,
  input: SwitchBindingProviderInput,
): Promise<
  | {
      ok: true;
      dryRun: true;
      bindingId: string;
      affectedChannels: Array<{
        id: string;
        alias: string;
        displayName: string;
        kind: ChannelKind;
      }>;
    }
  | {
      ok: true;
      dryRun: false;
      bindingId: string;
      affectedChannels: Array<{
        id: string;
        alias: string;
        displayName: string;
        kind: ChannelKind;
      }>;
    }
  | {
      ok: false;
      statusCode: 400 | 404 | 409 | 502;
      error: string;
      diagnostic?: PushErrorDiagnostic;
    }
> {
  const existingBinding = runtime.db.db
    .select()
    .from(channelBindings)
    .where(eq(channelBindings.id, bindingId))
    .get();
  if (!existingBinding) {
    return { ok: false, statusCode: 404, error: 'Channel binding not found' };
  }

  const newAccount = runtime.db.db
    .select()
    .from(providerAccounts)
    .where(eq(providerAccounts.id, input.newProviderAccountId))
    .get();
  if (!newAccount) {
    return { ok: false, statusCode: 404, error: 'Target provider account not found' };
  }

  const decoded = runtime.providers.decodeAccountRow(newAccount, runtime.secrets.encryptKey);
  const nextTargetType = providerTargetTypeSchema.parse(
    input.targetType ?? existingBinding.targetType,
  );
  if (!runtime.providers.isTargetTypeSupported(decoded.providerType, nextTargetType)) {
    return {
      ok: false,
      statusCode: 400,
      error: `Provider type "${decoded.providerType}" does not support targetType "${nextTargetType}"`,
    };
  }
  const nextTargetId = input.targetId ?? existingBinding.targetId;
  const nextTargetLabel =
    input.targetLabel === undefined ? existingBinding.targetLabel : input.targetLabel;

  // Impact scope covers every channel/group referencing the same physical binding or this bindingId.
  const impactedRows = runtime.db.db
    .select({
      bindingId: channelBindings.id,
      channelId: channelAliases.id,
      alias: channelAliases.alias,
      displayName: channelAliases.displayName,
      kind: channelAliases.kind,
    })
    .from(channelBindings)
    .innerJoin(channelAliases, eq(channelBindings.channelAliasId, channelAliases.id))
    .where(
      sql`${channelBindings.id} = ${bindingId} OR (${channelBindings.providerAccountId} = ${existingBinding.providerAccountId} AND ${channelBindings.targetType} = ${existingBinding.targetType} AND ${channelBindings.targetId} = ${existingBinding.targetId})`,
    )
    .all();

  const seenChannel = new Set<string>();
  const affectedChannels: Array<{
    id: string;
    alias: string;
    displayName: string;
    kind: ChannelKind;
  }> = [];
  for (const row of impactedRows) {
    if (seenChannel.has(row.channelId)) continue;
    seenChannel.add(row.channelId);
    const totalBindings = Number(
      runtime.db.db
        .select({ count: sql<number>`count(*)` })
        .from(channelBindings)
        .where(eq(channelBindings.channelAliasId, row.channelId))
        .get()?.count ?? 0,
    );
    affectedChannels.push({
      id: row.channelId,
      alias: row.alias,
      displayName: row.displayName,
      kind: classifyChannelKind(row.kind, totalBindings),
    });
  }

  if (input.dryRun) {
    return { ok: true, dryRun: true, bindingId, affectedChannels };
  }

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
    return { ok: false, statusCode: 400, error: diagnostic.rawMessage, diagnostic };
  }

  try {
    await runtime.providers.verifyCredentials(decoded.providerType, {
      config: decoded.config,
      secret: decoded.secret,
      proxyUrl: effectiveProxy,
      signal: AbortSignal.timeout(settings.httpTimeoutMs),
    });
    if (input.sendTestMessage) {
      await runtime.providers.send({
        account: decoded,
        targetType: nextTargetType,
        targetId: nextTargetId,
        message: {
          dispatchId: `switch-verify-${randomUUID()}`,
          deliveryJobId: `switch-verify-job-${randomUUID()}`,
          title: TEST_PUSH_DEFAULTS.title,
          content: `机器人切换验证成功：当前接收位置已切换至「${decoded.name}」。`,
          format: DEFAULT_PUSH.format,
          urgency: DEFAULT_PUSH.urgency,
          metadata: { source: 'provider-switch-verification' },
        },
        proxyUrl: effectiveProxy,
        settings,
        signal: AbortSignal.timeout(settings.httpTimeoutMs),
      });
    }
  } catch (err) {
    const diagnostic = translateProviderError(decoded.providerType, err);
    return {
      ok: false,
      statusCode: 502,
      error: diagnostic.rawMessage,
      diagnostic,
    };
  }

  const nextIsGroup = inferIsGroup(
    decoded.providerType,
    nextTargetType,
    nextTargetId,
    input.chatKind ?? existingBinding.chatKind,
  );
  const nextChatKind =
    input.chatKind && input.chatKind !== 'auto'
      ? input.chatKind
      : nextIsGroup
        ? 'group'
        : 'private';
  const nowIso = new Date(runtime.now()).toISOString();
  try {
    runtime.db.client.transaction(() => {
      for (const row of impactedRows) {
        runtime.db.db
          .update(channelBindings)
          .set({
            providerAccountId: input.newProviderAccountId,
            targetType: nextTargetType,
            targetId: nextTargetId,
            targetLabel: nextTargetLabel,
            chatKind: nextChatKind,
            updatedAt: nowIso,
          })
          .where(eq(channelBindings.id, row.bindingId))
          .run();
      }
    })();
  } catch (err) {
    if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
      return {
        ok: false,
        statusCode: 409,
        error: 'Target provider and chat binding already exists in one of the affected groups',
      };
    }
    throw err;
  }

  return { ok: true, dryRun: false, bindingId, affectedChannels };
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
    status: row.status as GatewayDeliveryStatusItem['status'],
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    nextAttemptAt: row.nextAttemptAt,
    lastError: row.lastError,
    lastErrorCode: row.lastErrorCode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deliveredAt: row.deliveredAt,
  }));
}

export function getGatewayOverviewSummary(runtime: ChatGatewayRuntime): GatewayOverviewSummary {
  const nowMs = runtime.now();
  const quotaDate = formatChinaQuotaDate(nowMs);
  const offsetMinutes = QUOTA_DEFAULTS.resetOffsetMinutes;
  const sign = offsetMinutes < 0 ? '-' : '+';
  const absMinutes = Math.abs(offsetMinutes);
  const hours = String(Math.floor(absMinutes / 60)).padStart(2, '0');
  const minutes = String(absMinutes % 60).padStart(2, '0');
  const todayStartIso = new Date(
    `${quotaDate}T00:00:00.000${sign}${hours}:${minutes}`,
  ).toISOString();
  const settings = readGatewaySettings(runtime.db);

  const accountRows = runtime.db.db
    .select({ enabled: providerAccounts.enabled })
    .from(providerAccounts)
    .all();
  const aliasRows = runtime.db.db
    .select({ enabled: channelAliases.enabled })
    .from(channelAliases)
    .all();
  const bindingRows = runtime.db.db
    .select({
      providerAccountId: channelBindings.providerAccountId,
      targetType: channelBindings.targetType,
      targetId: channelBindings.targetId,
      targetLabel: channelBindings.targetLabel,
      enabled: channelBindings.enabled,
      accountEnabled: providerAccounts.enabled,
    })
    .from(channelBindings)
    .innerJoin(providerAccounts, eq(channelBindings.providerAccountId, providerAccounts.id))
    .all();

  const labelByKey = new Map<string, string>();
  let activeBindings = 0;
  for (const row of bindingRows) {
    if (row.enabled && row.accountEnabled) activeBindings += 1;
    if (row.targetLabel?.trim()) {
      const key = `${row.providerAccountId}:${row.targetType}:${row.targetId}`;
      if (!labelByKey.has(key)) labelByKey.set(key, row.targetLabel.trim());
    }
  }

  const statusCounts = runtime.db.db
    .select({ status: deliveryJobs.status, count: sql<number>`count(*)` })
    .from(deliveryJobs)
    .groupBy(deliveryJobs.status)
    .all();
  const deliveries = {
    deliveredToday: 0,
    totalDelivered: 0,
    pending: 0,
    processing: 0,
    retrying: 0,
    deadLetter: 0,
  };
  for (const row of statusCounts) {
    const count = Number(row.count);
    if (row.status === 'pending') deliveries.pending = count;
    else if (row.status === 'processing') deliveries.processing = count;
    else if (row.status === 'retrying') deliveries.retrying = count;
    else if (row.status === 'delivered') deliveries.totalDelivered = count;
    else if (row.status === 'dead_letter') deliveries.deadLetter = count;
  }
  const deliveredTodayRow = runtime.db.db
    .select({ count: sql<number>`count(*)` })
    .from(deliveryJobs)
    .where(and(eq(deliveryJobs.status, 'delivered'), gte(deliveryJobs.deliveredAt, todayStartIso)))
    .get();
  deliveries.deliveredToday = Number(deliveredTodayRow?.count ?? 0);

  const quotaRows = runtime.db.db
    .select()
    .from(quotaCounters)
    .where(eq(quotaCounters.quotaDate, quotaDate))
    .orderBy(desc(quotaCounters.sentCount))
    .all();

  return {
    ok: true,
    providers: {
      total: accountRows.length,
      enabled: accountRows.filter((row) => row.enabled).length,
    },
    channels: {
      total: aliasRows.length,
      enabled: aliasRows.filter((row) => row.enabled).length,
      activeBindings,
    },
    deliveries,
    quota: {
      date: quotaDate,
      dailyLimit: settings.qqDailyQuotaLimit,
      warningThreshold: settings.qqDailyQuotaWarningThreshold,
      items: quotaRows.map((row) => ({
        providerAccountId: row.providerAccountId,
        targetType: row.targetType,
        targetId: row.targetId,
        targetLabel:
          labelByKey.get(`${row.providerAccountId}:${row.targetType}:${row.targetId}`) ?? null,
        sentCount: row.sentCount,
        dailyLimit: row.dailyLimit,
        warningTriggered: row.warningTriggered,
      })),
    },
  };
}
