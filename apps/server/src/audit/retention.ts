import type { ServiceLogger } from '@mg/shared';
import { lte } from 'drizzle-orm';
import { mailBodyClaims, type WebhookHubDbHandle } from '../db';
import { DEFAULT_RETENTION_INTERVAL_MS } from '@mg/shared/contracts';
import { getAuditRetentionDays } from '../settings';
import { pruneAiFailures } from './ai-failures';
import { pruneAudits, type AuditPruneResult } from './store';

const DAY_MS = 24 * 60 * 60 * 1000;

function tableExists(handle: WebhookHubDbHandle, tableName: string): boolean {
  const row = handle.client
    .query<{ name: string }, [string]>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .get(tableName);
  return row !== null;
}

export interface AuditRetentionWorkerOptions {
  db: WebhookHubDbHandle;
  now: () => number;
  logger: ServiceLogger;
  intervalMs?: number;
}

export interface AuditRetentionPassResult extends AuditPruneResult {
  retentionDays: number;
  /** Encrypted failed-AI-exchange rows removed because their own window closed. */
  aiFailuresDeleted: number;
  dedupKeysDeleted: number;
  outboxDeleted: number;
  deliveryJobsDeleted: number;
  pollLogsDeleted: number;
}

/**
 * Runs one retention pass across expired audits, raw payloads, mail-body claims, dedup/replay keys,
 * failed AI exchanges, and terminal records in unified-DB module tables when present.
 */
export function runAuditRetentionPass(
  handle: WebhookHubDbHandle,
  nowMs: number,
): AuditRetentionPassResult {
  const retentionDays = getAuditRetentionDays(handle);
  const cutoffIso = new Date(nowMs - retentionDays * DAY_MS).toISOString();
  handle.db.delete(mailBodyClaims).where(lte(mailBodyClaims.expiresAt, nowMs)).run();
  const dedupDeleted = handle.client
    .query('DELETE FROM dedup_keys WHERE expires_at <= ?')
    .run(nowMs);
  const aiFailuresDeleted = pruneAiFailures(handle, nowMs);

  let outboxDeleted = 0;
  if (tableExists(handle, 'push_outbox')) {
    outboxDeleted = handle.client
      .query(
        "DELETE FROM push_outbox WHERE status IN ('delivered', 'failed', 'suppressed', 'dead') AND updated_at <= ?",
      )
      .run(cutoffIso).changes;
  }

  let deliveryJobsDeleted = 0;
  if (tableExists(handle, 'delivery_jobs')) {
    deliveryJobsDeleted = handle.client
      .query(
        "DELETE FROM delivery_jobs WHERE status IN ('delivered', 'failed', 'dead', 'cancelled', 'suppressed') AND updated_at <= ?",
      )
      .run(cutoffIso).changes;
  }

  let pollLogsDeleted = 0;
  if (tableExists(handle, 'poll_logs')) {
    pollLogsDeleted = handle.client
      .query('DELETE FROM poll_logs WHERE started_at <= ?')
      .run(cutoffIso).changes;
  }

  return {
    retentionDays,
    aiFailuresDeleted,
    dedupKeysDeleted: dedupDeleted.changes,
    outboxDeleted,
    deliveryJobsDeleted,
    pollLogsDeleted,
    ...pruneAudits(handle, { nowMs, retentionDays }),
  };
}

/**
 * Periodically prunes expired audits and raw payloads. Returns a stop function; the timer is
 * unref'd so it never keeps a short-lived process (or test run) alive.
 */
export function startAuditRetentionWorker(options: AuditRetentionWorkerOptions): () => void {
  const intervalMs = options.intervalMs ?? DEFAULT_RETENTION_INTERVAL_MS;
  const timer = setInterval(() => {
    try {
      const result = runAuditRetentionPass(options.db, options.now());
      if (result.deleted > 0 || result.rawPayloadsCleared > 0 || result.aiFailuresDeleted > 0) {
        options.logger.info('audit', 'Pruned event audits', {
          retentionDays: result.retentionDays,
          deleted: result.deleted,
          rawPayloadsCleared: result.rawPayloadsCleared,
          aiFailuresDeleted: result.aiFailuresDeleted,
        });
      }
    } catch (err) {
      options.logger.error('audit', 'Audit retention pass failed', { error: err });
    }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
