import {
  pushProviderTypeSchema,
  pushTargetTypeSchema,
  type ChannelAliasSummary,
  type ChannelKind,
  type ChannelStatus,
  type ChannelTargetSummary,
  type PushProviderType,
  type PushTargetType,
  type TargetBindingStatus,
} from '@mg/shared';
import { asc, eq } from 'drizzle-orm';
import { channelAliases, channelBindings, providerAccounts } from './db';
import type { ChatGatewayRuntime } from './runtime';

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

function queryChannelBindingsWithProviders(runtime: ChatGatewayRuntime, aliasId?: string) {
  const baseQuery = runtime.db.db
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
    .innerJoin(providerAccounts, eq(channelBindings.providerAccountId, providerAccounts.id));
  return (aliasId ? baseQuery.where(eq(channelBindings.channelAliasId, aliasId)) : baseQuery)
    .orderBy(asc(channelBindings.createdAt), asc(channelBindings.id))
    .all();
}

function isBindingActive(
  runtime: ChatGatewayRuntime,
  row: {
    providerType: string;
    targetType: string;
    providerAccountEnabled: boolean;
    enabled: boolean;
  },
): boolean {
  const parsedProvider = pushProviderTypeSchema.safeParse(row.providerType);
  const parsedTarget = pushTargetTypeSchema.safeParse(row.targetType);
  if (!parsedProvider.success || !parsedTarget.success) return false;
  return (
    row.enabled &&
    row.providerAccountEnabled &&
    runtime.providers.isTargetTypeSupported(parsedProvider.data, parsedTarget.data)
  );
}

/**
 * Lists raw channel alias rows with their joined bindings and active binding counts (used by
 * `GET /api/chat/channels` with the same target-support active semantics as `/destinations`).
 */
export function listChannelAliasRecords(runtime: ChatGatewayRuntime) {
  const aliases = runtime.db.db
    .select()
    .from(channelAliases)
    .orderBy(asc(channelAliases.alias))
    .all();
  const bindingRows = queryChannelBindingsWithProviders(runtime);
  const byAlias = new Map<string, typeof bindingRows>();
  for (const binding of bindingRows) {
    const list = byAlias.get(binding.channelAliasId) ?? [];
    list.push(binding);
    byAlias.set(binding.channelAliasId, list);
  }
  return aliases.map((row) => {
    const bindings = byAlias.get(row.id) ?? [];
    return {
      ...row,
      bindingCount: bindings.length,
      activeBindingCount: bindings.filter((binding) => isBindingActive(runtime, binding)).length,
      bindings,
    };
  });
}

export function listChannelSummaries(
  runtime: ChatGatewayRuntime,
  options?: { includeDisabled?: boolean; detailed?: boolean; aliasId?: string },
): ChannelAliasSummary[] {
  const includeDisabled = options?.includeDisabled ?? false;
  const detailed = options?.detailed ?? includeDisabled;
  const aliasId = options?.aliasId;
  const aliasRows = aliasId
    ? runtime.db.db.select().from(channelAliases).where(eq(channelAliases.id, aliasId)).all()
    : includeDisabled
      ? runtime.db.db.select().from(channelAliases).orderBy(asc(channelAliases.alias)).all()
      : runtime.db.db
          .select()
          .from(channelAliases)
          .where(eq(channelAliases.enabled, true))
          .orderBy(asc(channelAliases.alias))
          .all();

  if (aliasRows.length === 0) return [];

  const bindingRows = queryChannelBindingsWithProviders(runtime, aliasId);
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
        : !row.providerAccountEnabled
          ? 'provider_disabled'
          : !row.enabled
            ? 'disabled'
            : 'active';
      const label = row.targetLabel?.trim();
      const summary: ChannelTargetSummary = detailed
        ? {
            bindingId: row.id,
            providerAccountId: row.providerAccountId,
            targetType: parsedTarget.data,
            targetId: row.targetId,
            label: label && label.length > 0 ? label : null,
            providerType: parsedProvider.data,
            accountName: row.providerAccountName,
            isGroup,
            enabled: row.enabled,
            providerEnabled: row.providerAccountEnabled,
            status: targetStatus,
          }
        : {
            targetType: parsedTarget.data,
            targetId: row.targetId,
            label: label && label.length > 0 ? label : null,
            providerType: parsedProvider.data,
            accountName: row.providerAccountName,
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

export function getChannelSummary(
  runtime: ChatGatewayRuntime,
  channelId: string,
): ChannelAliasSummary | undefined {
  return listChannelSummaries(runtime, { includeDisabled: true, aliasId: channelId })[0];
}
