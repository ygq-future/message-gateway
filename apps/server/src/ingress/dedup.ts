import { and, eq, lte } from 'drizzle-orm';
import { dedupKeys, type WebhookHubDbHandle } from '../db';

export interface DedupClaim {
  status: 'accepted' | 'deduplicated';
}

export interface DedupClaimInput {
  scope: string;
  key: string;
  windowSeconds: number;
  nowMs: number;
}

export function claimDedupKey(handle: WebhookHubDbHandle, input: DedupClaimInput): DedupClaim {
  const expiresAt = input.nowMs + input.windowSeconds * 1000;

  const status = handle.client.transaction(() => {
    handle.db
      .delete(dedupKeys)
      .where(
        and(
          eq(dedupKeys.sourceKey, input.scope),
          eq(dedupKeys.dedupKey, input.key),
          lte(dedupKeys.expiresAt, input.nowMs),
        ),
      )
      .run();

    const inserted = handle.db
      .insert(dedupKeys)
      .values({
        sourceKey: input.scope,
        dedupKey: input.key,
        expiresAt,
        createdAt: input.nowMs,
      })
      .onConflictDoNothing()
      .returning({ dedupKey: dedupKeys.dedupKey })
      .all();

    return inserted.length > 0 ? ('accepted' as const) : ('deduplicated' as const);
  })();

  return { status };
}

export function releaseDedupKey(handle: WebhookHubDbHandle, scope: string, key: string): void {
  handle.db
    .delete(dedupKeys)
    .where(and(eq(dedupKeys.sourceKey, scope), eq(dedupKeys.dedupKey, key)))
    .run();
}
