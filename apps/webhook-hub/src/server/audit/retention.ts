import type { ServiceLogger } from '@mg/shared';
import { lte } from 'drizzle-orm';
import { mailBodyClaims, type WebhookHubDbHandle } from '../db';
import { DEFAULT_RETENTION_INTERVAL_MS } from '../../defaults';
import { getAuditRetentionDays } from '../settings';
import { deleteFinishedMailJobs } from '../mail-queue/store';
import { pruneAiFailures } from './ai-failures';
import { pruneRedactionMappings } from './redaction-mappings';
import { pruneAudits, type AuditPruneResult } from './store';

export interface AuditRetentionWorkerOptions {
  db: WebhookHubDbHandle;
  now: () => number;
  logger: ServiceLogger;
  intervalMs?: number;
}

export interface AuditRetentionPassResult extends AuditPruneResult {
  retentionDays: number;
  /** Encrypted redaction-history rows removed because their own, shorter window closed. */
  mappingsDeleted: number;
  /** Encrypted failed-AI-exchange rows removed because their own window closed. */
  aiFailuresDeleted: number;
}

/**
 * Runs one retention pass: expired audits, expired raw payloads, expired mail-body claims and the
 * independently configured redaction-mapping history.
 */
export function runAuditRetentionPass(
  handle: WebhookHubDbHandle,
  nowMs: number,
): AuditRetentionPassResult {
  const retentionDays = getAuditRetentionDays(handle);
  handle.db.delete(mailBodyClaims).where(lte(mailBodyClaims.expiresAt, nowMs)).run();
  const mappingsDeleted = pruneRedactionMappings(handle, nowMs);
  const aiFailuresDeleted = pruneAiFailures(handle, nowMs);
  deleteFinishedMailJobs(handle, { beforeMs: nowMs - retentionDays * 86_400_000 });
  return {
    retentionDays,
    mappingsDeleted,
    aiFailuresDeleted,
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
      if (
        result.deleted > 0 ||
        result.rawPayloadsCleared > 0 ||
        result.mappingsDeleted > 0 ||
        result.aiFailuresDeleted > 0
      ) {
        options.logger.info('audit', 'Pruned event audits', {
          retentionDays: result.retentionDays,
          deleted: result.deleted,
          rawPayloadsCleared: result.rawPayloadsCleared,
          mappingsDeleted: result.mappingsDeleted,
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
