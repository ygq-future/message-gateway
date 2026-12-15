import type { CanonicalEvent, MailHubRouteSummary } from '@mg/shared';
import { MAIL_ROUTE_REASON_MAX_CHARS } from '../../defaults';
import { findEventAudit } from '../audit/store';
import type { AuditRouteOutcome } from '../audit/types';
import type { WebhookHubDbHandle } from '../db';
import type { MailJobRow } from '../db/mail-jobs-schema';
import type { EventProcessingResult } from '../processing/pipeline';
import { readMailJobHeaders, readMailJobPayload } from './store';
import type { MailJobOutcome } from './worker';

/** Context the pipeline needs for an event replayed from the durable queue. */
export interface MailJobEventContext {
  origin: 'internal';
  sourceKey: string;
  receivedAt: string;
  dedupKey: string;
  contentType: string | null;
  headers: Record<string, string>;
  /** Decrypted canonical payload bytes; internal mail retention and replay both expect a body. */
  rawBody: Buffer;
}

export interface MailJobProcessorDeps {
  db: WebhookHubDbHandle;
  /** Master key for the encrypted job payload and headers. */
  encryptKey: string;
  processEvent(event: CanonicalEvent, context: MailJobEventContext): Promise<EventProcessingResult>;
}

function toRouteSummaries(routes: readonly AuditRouteOutcome[]): MailHubRouteSummary[] {
  return routes.map((route) => ({
    channelAlias: route.channelAlias,
    status: route.status,
    acceptedCount: route.acceptedCount ?? 0,
    ...(route.reason ? { reason: route.reason.slice(0, MAIL_ROUTE_REASON_MAX_CHARS) } : {}),
  }));
}

/**
 * Runs the Hub pipeline for one queued mail job and returns the audit-derived outcome.
 *
 * The job row is the only source of truth for the payload, so a restart or retry always replays
 * exactly what was accepted. Mail-body deduplication and claims already ran before enqueueing, so
 * a replayed generation cannot suppress a newer attempt.
 */
export function createMailJobProcessor(deps: MailJobProcessorDeps) {
  return async function processMailJob(job: MailJobRow): Promise<MailJobOutcome> {
    const { event, rawBody } = readMailJobPayload(job, deps.encryptKey);
    const result = await deps.processEvent(event, {
      origin: 'internal',
      sourceKey: job.sourceKey,
      receivedAt: job.receivedAt,
      dedupKey: job.idempotencyKey,
      contentType: job.contentType,
      headers: readMailJobHeaders(job, deps.encryptKey),
      rawBody,
    });
    const audit = findEventAudit(deps.db, result.auditId);
    return {
      auditId: result.auditId,
      status: audit?.status ?? result.status,
      suppressionReason: audit?.routing.suppressionReason,
      routes: toRouteSummaries(audit?.routing.routes ?? []),
    };
  };
}
