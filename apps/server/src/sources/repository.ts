import { randomUUID } from 'node:crypto';
import { decryptSecret, encryptSecret } from '@mg/shared';
import { asc, eq } from 'drizzle-orm';
import type { WebhookHubDbHandle } from '../db';
import { sources, type SourceInsert } from '../db/schema';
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
    key: existing.key,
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

  const prevSerialized = serializeSourceValues(existing);
  const nextSerialized = serializeSourceValues({ ...merged, secretEnc });
  if (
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

  handle.db
    .update(sources)
    .set({
      ...nextSerialized,
      updatedAt: new Date(nowMs).toISOString(),
    })
    .where(eq(sources.id, id))
    .run();

  return findSourceById(handle, id);
}

export function deleteSource(handle: WebhookHubDbHandle, id: string): boolean {
  const removed = handle.db
    .delete(sources)
    .where(eq(sources.id, id))
    .returning({ id: sources.id })
    .all();
  return removed.length > 0;
}
