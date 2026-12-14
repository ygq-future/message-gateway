import type { ServiceLogger } from '@mg/shared';
import { lte } from 'drizzle-orm';
import { mailBodyClaims, type WebhookHubDbHandle } from '../db';
import { getAuditRetentionDays } from '../settings';
import { pruneAudits, type AuditPruneResult } from './store';

export const DEFAULT_RETENTION_INTERVAL_MS = 60 * 60 * 1000;

export interface AuditRetentionWorkerOptions {
  db: WebhookHubDbHandle;
  now: () => number;
  logger: ServiceLogger;
  intervalMs?: number;
}

/** Runs one retention pass using the configured audit retention window. */
export function runAuditRetentionPass(
  handle: WebhookHubDbHandle,
  nowMs: number,
): AuditPruneResult & { retentionDays: number } {
  const retentionDays = getAuditRetentionDays(handle);
  handle.db.delete(mailBodyClaims).where(lte(mailBodyClaims.expiresAt, nowMs)).run();
  return { retentionDays, ...pruneAudits(handle, { nowMs, retentionDays }) };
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
      if (result.deleted > 0 || result.rawPayloadsCleared > 0) {
        options.logger.info('audit', 'Pruned event audits', {
          retentionDays: result.retentionDays,
          deleted: result.deleted,
          rawPayloadsCleared: result.rawPayloadsCleared,
        });
      }
    } catch (err) {
      options.logger.error('audit', 'Audit retention pass failed', { error: err });
    }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
