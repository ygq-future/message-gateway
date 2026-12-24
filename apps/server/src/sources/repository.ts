import { randomUUID } from 'node:crypto';
import { decryptSecret, encryptSecret } from '@mg/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { WebhookHubDbHandle } from '../db';
import { aiFailures } from '../db/ai-failures-schema';
import {
  dedupKeys,
  eventAudits,
  routingRules,
  sourceNotificationStates,
  sources,
  type SourceInsert,
} from '../db/schema';
import { makeSourceRef } from '../routing/source-binding';
import {
  rowToSourceConfig,
  sourceAdapterConfigStorage,
  sourceAuthConfigStorage,
  sourceDefinitionSchema,
  type CreateSourceInput,
  type SourceConfig,
  type UpdateSourceInput,
} from './config';

export class SourceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceValidationError';
  }
}

export class SourceConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceConflictError';
  }
}

export function sourceSecretAad(id: string): string {
  return `webhook-hub:source:${id}`;
}

function serializeSourceValues(input: {
  name: string;
  enabled: boolean;
  mode: string;
  auth: SourceConfig['auth'];
  secretEnc: string | null;
  trustedInternal: boolean;
  adapter: SourceConfig['adapter'];
  rateLimit: SourceConfig['rateLimit'];
  dedupWindowSeconds: number;
  dedupHeaderName?: string | null;
  reply: SourceConfig['reply'];
}) {
  return {
    name: input.name,
    enabled: input.enabled,
    mode: input.mode,
    authType: input.auth.type,
    authConfigJson: JSON.stringify(sourceAuthConfigStorage(input.auth)),
    secretEnc: input.secretEnc,
    trustedInternal: input.trustedInternal,
    adapterType: input.adapter.type,
    adapterConfigJson: JSON.stringify(sourceAdapterConfigStorage(input.adapter)),
    rateLimitJson: JSON.stringify(input.rateLimit),
    dedupWindowSeconds: input.dedupWindowSeconds,
    dedupHeaderName: input.dedupHeaderName ?? null,
    replyConfigJson: JSON.stringify(input.reply),
  };
}

export function listSources(handle: WebhookHubDbHandle): SourceConfig[] {
  return handle.db.select().from(sources).orderBy(asc(sources.key)).all().map(rowToSourceConfig);
}

export function listSourceNames(handle: WebhookHubDbHandle): {
  byKey: Map<string, string>;
  byId: Map<string, string>;
} {
  const byKey = new Map<string, string>();
  const byId = new Map<string, string>();
  for (const row of handle.db
    .select({ id: sources.id, key: sources.key, name: sources.name })
    .from(sources)
    .all()) {
    byKey.set(row.key, row.name);
    byId.set(row.id, row.name);
  }
  return { byKey, byId };
}

export function findSourceById(handle: WebhookHubDbHandle, id: string): SourceConfig | undefined {
  const row = handle.db.select().from(sources).where(eq(sources.id, id)).get();
  return row ? rowToSourceConfig(row) : undefined;
}

export function findSourceByKey(handle: WebhookHubDbHandle, key: string): SourceConfig | undefined {
  const row = handle.db.select().from(sources).where(eq(sources.key, key)).get();
  return row ? rowToSourceConfig(row) : undefined;
}

export function decryptSourceSecret(source: SourceConfig, encryptKey: string): string | null {
  if (!source.secretEnc) return null;
  return decryptSecret(source.secretEnc, encryptKey, sourceSecretAad(source.id));
}

export function createSource(
  handle: WebhookHubDbHandle,
  input: CreateSourceInput,
  encryptKey: string,
  nowMs = Date.now(),
): SourceConfig {
  const id = randomUUID();
  const nowIso = new Date(nowMs).toISOString();
  const authSecret = input.authSecret?.trim();
  if (input.auth.type !== 'none' && !authSecret) {
    throw new SourceValidationError('authSecret is required for authenticated sources');
  }
  const secretEnc = authSecret ? encryptSecret(authSecret, encryptKey, sourceSecretAad(id)) : null;

  const values: SourceInsert = {
    id,
    key: input.key,
    ...serializeSourceValues({ ...input, secretEnc }),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  try {
    handle.db.insert(sources).values(values).run();
  } catch (err) {
    if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
      throw new SourceConflictError(`Source key "${input.key}" already exists`);
    }
    throw err;
  }

  const created = findSourceById(handle, id);
  if (!created) throw new Error('Created source could not be reloaded');
  return created;
}

export function updateSource(
  handle: WebhookHubDbHandle,
  id: string,
  patch: UpdateSourceInput,
  encryptKey: string,
  nowMs = Date.now(),
): SourceConfig | undefined {
  const existing = findSourceById(handle, id);
  if (!existing) return undefined;

  const merged = sourceDefinitionSchema.parse({
    key: patch.key ?? existing.key,
    name: patch.name ?? existing.name,
    enabled: patch.enabled ?? existing.enabled,
    mode: patch.mode ?? existing.mode,
    auth: patch.auth ?? existing.auth,
    trustedInternal: patch.trustedInternal ?? existing.trustedInternal,
    adapter: patch.adapter ?? existing.adapter,
    rateLimit: patch.rateLimit ?? existing.rateLimit,
    dedupWindowSeconds: patch.dedupWindowSeconds ?? existing.dedupWindowSeconds,
    dedupHeaderName:
      patch.dedupHeaderName === undefined ? existing.dedupHeaderName : patch.dedupHeaderName,
    reply: patch.reply ?? existing.reply,
  });

  let secretEnc = existing.secretEnc;
  if (merged.auth.type === 'none') {
    secretEnc = null;
  } else if (patch.authSecret !== undefined) {
    let secretChanged = true;
    if (existing.secretEnc) {
      try {
        secretChanged =
          decryptSecret(existing.secretEnc, encryptKey, sourceSecretAad(id)) !== patch.authSecret;
      } catch {
        secretChanged = true;
      }
    }
    if (secretChanged) {
      secretEnc = encryptSecret(patch.authSecret, encryptKey, sourceSecretAad(id));
    }
  } else if (!secretEnc) {
    throw new SourceValidationError('authSecret is required for authenticated sources');
  }

  const keyChanged = existing.key !== merged.key;
  const prevSerialized = serializeSourceValues(existing);
  const nextSerialized = serializeSourceValues({ ...merged, secretEnc });
  if (
    !keyChanged &&
    prevSerialized.name === nextSerialized.name &&
    prevSerialized.enabled === nextSerialized.enabled &&
    prevSerialized.mode === nextSerialized.mode &&
    prevSerialized.authType === nextSerialized.authType &&
    prevSerialized.authConfigJson === nextSerialized.authConfigJson &&
    prevSerialized.secretEnc === nextSerialized.secretEnc &&
    prevSerialized.trustedInternal === nextSerialized.trustedInternal &&
    prevSerialized.adapterType === nextSerialized.adapterType &&
    prevSerialized.adapterConfigJson === nextSerialized.adapterConfigJson &&
    prevSerialized.rateLimitJson === nextSerialized.rateLimitJson &&
    prevSerialized.dedupWindowSeconds === nextSerialized.dedupWindowSeconds &&
    prevSerialized.dedupHeaderName === nextSerialized.dedupHeaderName &&
    prevSerialized.replyConfigJson === nextSerialized.replyConfigJson
  ) {
    return existing;
  }

  const nowIso = new Date(nowMs).toISOString();
  try {
    handle.client.transaction(() => {
      handle.db
        .update(sources)
        .set({
          key: merged.key,
          ...nextSerialized,
          updatedAt: nowIso,
        })
        .where(eq(sources.id, id))
        .run();

      if (keyChanged) {
        cascadeSourceKeyRename(handle, existing.key, merged.key, nowIso);
      }
    })();
  } catch (err) {
    if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
      throw new SourceConflictError(`Source key "${merged.key}" already exists`);
    }
    throw err;
  }

  return findSourceById(handle, id);
}

function cascadeSourceKeyRename(
  handle: WebhookHubDbHandle,
  oldKey: string,
  newKey: string,
  nowIso: string,
): void {
  for (const rule of handle.db
    .select({
      id: routingRules.id,
      conditionsJson: routingRules.conditionsJson,
      version: routingRules.version,
    })
    .from(routingRules)
    .all()) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rule.conditionsJson) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!Array.isArray(parsed.sourceKeys) || !parsed.sourceKeys.includes(oldKey)) continue;
    const nextSourceKeys = Array.from(
      new Set(parsed.sourceKeys.map((entry: unknown) => (entry === oldKey ? newKey : entry))),
    );
    handle.db
      .update(routingRules)
      .set({
        conditionsJson: JSON.stringify({ ...parsed, sourceKeys: nextSourceKeys }),
        version: rule.version + 1,
        updatedAt: nowIso,
      })
      .where(eq(routingRules.id, rule.id))
      .run();
  }

  const oldRef = makeSourceRef('webhook', oldKey);
  const newRef = makeSourceRef('webhook', newKey);
  const pausedRow = handle.db
    .select({ sourceRef: sourceNotificationStates.sourceRef })
    .from(sourceNotificationStates)
    .where(eq(sourceNotificationStates.sourceRef, oldRef))
    .get();
  if (pausedRow) {
    handle.db
      .delete(sourceNotificationStates)
      .where(eq(sourceNotificationStates.sourceRef, newRef))
      .run();
    handle.db
      .update(sourceNotificationStates)
      .set({ sourceRef: newRef, updatedAt: nowIso })
      .where(eq(sourceNotificationStates.sourceRef, oldRef))
      .run();
  }

  handle.db.delete(dedupKeys).where(eq(dedupKeys.sourceKey, newKey)).run();
  handle.db
    .update(dedupKeys)
    .set({ sourceKey: newKey })
    .where(eq(dedupKeys.sourceKey, oldKey))
    .run();

  handle.db
    .update(eventAudits)
    .set({ sourceKey: newKey })
    .where(and(eq(eventAudits.origin, 'hook'), eq(eventAudits.sourceKey, oldKey)))
    .run();

  handle.db
    .update(aiFailures)
    .set({ sourceKey: newKey })
    .where(eq(aiFailures.sourceKey, oldKey))
    .run();
}

export function deleteSource(handle: WebhookHubDbHandle, id: string): boolean {
  const removed = handle.db
    .delete(sources)
    .where(eq(sources.id, id))
    .returning({ id: sources.id })
    .all();
  return removed.length > 0;
}
