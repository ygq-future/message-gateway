import { readDeliveryJobs, type ChatGatewayRuntime, type DeliveryJobRow } from '@mg/chat-gateway';
import { readOutboxEntries, type MailCollectorRuntime } from '@mg/mail-collector';
import { deliveryJobStatusSchema, type MessageDeliveryQuery } from '@mg/shared';
import {
  auditStatusForSuppressionReason,
  readHistoryAudits,
  type WebhookHubRuntime,
} from '@mg/webhook-hub';

// Keep payloads out of the grouping and sorting work. Every stage can outlive its neighbours.
// Only recorded internal mail references can create a child row. Filters run before folding so
// a search that matches only the duplicate can still open it.
const PAGE_SQL = `
WITH args AS (
  SELECT lower(nullif(?1 ->> 'q','')) AS term, ?1 ->> 'channelAlias' AS channel,
    ?1 ->> 'sourceKey' AS source, ?1 ->> 'auditStatus' AS auditFilter,
    ?1 ->> 'aiStatus' AS aiFilter, ?1 ->> 'mailStatus' AS mailFilter,
    ?1 ->> 'status' AS targetFilter, ?1 ->> 'outcome' AS outcomeFilter,
    ?1 ->> 'from' AS startTime, ?1 ->> 'to' AS endTime, ?1 ->> 'bucket' AS selected
), audit_ids AS (
  SELECT id, event_id, row_number() OVER (PARTITION BY event_id ORDER BY created_at DESC,id DESC) AS rank
  FROM event_audits
), attempts AS (
  SELECT id, event_id, row_number() OVER (PARTITION BY event_id ORDER BY attempt DESC,created_at DESC) AS rank
  FROM mail_jobs
), targets AS MATERIALIZED (
  SELECT CASE WHEN nullif(event_id,'') IS NULL THEN 'dispatch:' || dispatch_id ELSE 'event:' || event_id END AS k,
    nullif(event_id,'') AS eventId, id, status, created_at,
    CASE WHEN term IS NOT NULL THEN instr(lower(coalesce(title,'') || ' ' || content),term)>0 END AS found
  FROM delivery_jobs CROSS JOIN args WHERE channel IS NULL OR channel_alias=channel
), delivery AS (
  SELECT k, eventId, min(created_at) AS started, max(found) AS found, count(*) AS n,
    sum(status='delivered') AS sent, max(status='dead_letter') AS dead,
    max(status='retrying') AS retrying, max(status IN ('pending','processing')) AS waiting,
    max(status=targetFilter) AS matches
  FROM targets CROSS JOIN args GROUP BY k
), keys AS (
  SELECT 'event:' || event_id AS k, event_id AS eventId FROM audit_ids WHERE rank=1
  UNION SELECT 'event:' || event_id, event_id FROM push_outbox
  UNION SELECT 'event:' || event_id, event_id FROM attempts WHERE rank=1
  UNION SELECT k, eventId FROM delivery
), messages AS (
  SELECT keys.k, keys.eventId, a.id AS auditId, m.id AS mailId, j.status AS jobStatus,
    coalesce(a.received_at,j.received_at,m.created_at,d.started) AS receivedAt,
    coalesce(a.source_key,j.source_key,m.source_key,'') AS sourceKey,
    coalesce(j.hub_status_reason,m.hub_status_reason) AS reason,
    a.status AS auditStatus, a.origin='internal' AND a.source_type='email' AS internalMail,
    CASE WHEN a.status='deduplicated' THEN a.stage_routing_json ->> '$.dedup.firstEventId' END AS original,
    CASE WHEN m.status='failed' THEN 'mail_failed'
         WHEN m.status IN ('pending','processing') THEN m.status
         WHEN j.status IN ('queued','processing') THEN 'processing'
         WHEN d.retrying THEN 'retrying'
         WHEN d.waiting THEN 'dispatched'
         WHEN d.dead THEN CASE WHEN d.sent>0 THEN 'partial' ELSE 'dead_letter' END
         WHEN d.sent>0 THEN CASE WHEN EXISTS (
           SELECT 1 FROM json_each(a.stage_routing_json,'$.routes') r WHERE r.value ->> 'status'='failed'
             AND (channel IS NULL OR r.value ->> 'channelAlias'=channel
               OR EXISTS (SELECT 1 FROM json_each(r.value,'$.channelAliases') WHERE value=channel))
         ) OR (channel IS NULL AND a.id IS NULL AND coalesce(j.hub_status,m.hub_status)='partial') THEN 'partial' ELSE 'delivered' END
         WHEN a.status='dispatched' THEN CASE WHEN EXISTS (
           SELECT 1 FROM json_each(a.stage_routing_json,'$.routes') r WHERE r.value ->> 'acceptedCount'=0
         ) AND NOT EXISTS (
           SELECT 1 FROM json_each(a.stage_routing_json,'$.routes') r WHERE r.value ->> 'acceptedCount'>0 OR r.value ->> 'deduplicatedCount'>0
         ) THEN 'dispatch_failed' ELSE 'unknown' END
         WHEN a.id IS NOT NULL THEN a.status
         WHEN coalesce(j.hub_status,m.hub_status)='failed' THEN 'mail_failed'
         WHEN coalesce(j.hub_status,m.hub_status) IN ('processing','suppressed','deduplicated','unrouted') THEN coalesce(j.hub_status,m.hub_status)
         ELSE 'unknown' END AS result
  FROM keys CROSS JOIN args
  LEFT JOIN audit_ids ai ON ai.event_id=keys.eventId AND ai.rank=1
  LEFT JOIN event_audits a ON a.id=ai.id
  LEFT JOIN attempts ON attempts.event_id=keys.eventId AND attempts.rank=1
  LEFT JOIN mail_jobs j ON j.id=attempts.id
  LEFT JOIN push_outbox m ON m.event_id=keys.eventId
  LEFT JOIN delivery d ON d.k=keys.k
  WHERE (channel IS NULL OR d.n>0) AND (targetFilter IS NULL OR d.matches)
    AND (source IS NULL OR sourceKey=source) AND (mailFilter IS NULL OR m.status=mailFilter)
    AND (auditFilter IS NULL OR a.status=auditFilter) AND (aiFilter IS NULL OR a.ai_status=aiFilter)
    AND (term IS NULL OR d.found OR instr(lower(keys.eventId),term)>0 OR instr(lower(sourceKey),term)>0
      OR instr(lower(a.stage_normalized_json ->> '$.event.title'),term)>0
      OR instr(lower(a.stage_normalized_json ->> '$.event.sender'),term)>0
      OR instr(lower(a.stage_normalized_json ->> '$.event.content'),term)>0
      OR (a.id IS NULL AND instr(lower(m.payload_json),term)>0))
), classified AS (
  SELECT *, CASE WHEN result='delivered' THEN 'delivered'
    WHEN result IN ('partial','dead_letter','mail_failed','dispatch_failed','unknown') THEN 'error'
    WHEN result IN ('processing','pending','dispatched','retrying') THEN 'processing'
    ELSE 'skipped' END AS bucket
  FROM messages
), eligible AS MATERIALIZED (
  SELECT c.* FROM classified c CROSS JOIN args
  WHERE (startTime IS NULL OR unixepoch(receivedAt,'subsec')*1000 >= startTime)
    AND (endTime IS NULL OR unixepoch(receivedAt,'subsec')*1000 <= endTime)
    AND (outcomeFilter IS NULL OR outcomeFilter=CASE
      WHEN result='unrouted' THEN 'collected_only' WHEN bucket='skipped' THEN 'ignored'
      WHEN result='partial' THEN 'partial_delivered' WHEN result='unknown' THEN 'result_unavailable'
      WHEN bucket='error' THEN 'failed' WHEN result IN ('pending','processing') THEN 'dispatched'
      ELSE result END)
), folded AS MATERIALIZED (
  SELECT e.*,coalesce(first.k,e.k) AS root FROM eligible e LEFT JOIN eligible first
    ON e.internalMail AND first.internalMail AND e.result='deduplicated' AND first.auditStatus<>'deduplicated'
      AND first.eventId=e.original AND e.eventId<>e.original
), roots AS (
  SELECT f.*, (selected IS NULL OR selected=bucket) AS matches FROM folded f CROSS JOIN args WHERE k=root
), totals AS (
  SELECT count(*) AS allCount, count(*) FILTER (WHERE matches) AS total,
    total(bucket='delivered') AS delivered,total(bucket='skipped') AS skipped,
    total(bucket='processing') AS processing,total(bucket='error') AS error FROM roots
), page AS (
  SELECT k,receivedAt FROM roots WHERE matches ORDER BY receivedAt DESC,k DESC LIMIT ?2 OFFSET ?3
)
SELECT totals.*, f.k, f.root, f.eventId, f.auditId, f.mailId, f.receivedAt, f.sourceKey, f.reason,
  f.jobStatus,f.bucket,f.result,t.id AS jobId
FROM totals LEFT JOIN page p ON true LEFT JOIN folded f ON f.root=p.k LEFT JOIN targets t ON t.k=f.k
ORDER BY p.receivedAt DESC,p.k DESC,f.k=f.root DESC,f.receivedAt DESC,f.k DESC
`;

type Bucket = NonNullable<MessageDeliveryQuery['bucket']>;
interface HistoryRow {
  k: string;
  root: string;
  eventId: string | null;
  auditId: string | null;
  mailId: string | null;
  jobId: string | null;
  receivedAt: string;
  sourceKey: string;
  jobStatus: string | null;
  result: string;
  reason: string | null;
  bucket: Bucket;
  allCount: number;
  total: number;
  delivered: number;
  skipped: number;
  processing: number;
  error: number;
}

export async function listMessageDeliveries(
  hub: WebhookHubRuntime,
  mail: MailCollectorRuntime,
  chat: ChatGatewayRuntime,
  query: MessageDeliveryQuery,
) {
  const { limit, offset } = query;
  const rows = mail.db.client
    .query<HistoryRow, [string, number, number]>(PAGE_SQL)
    .all(JSON.stringify(query), limit, offset);
  // The totals row remains present even when the page is empty.
  const counts = rows[0];
  if (!counts) throw new Error('Missing message totals');
  const page = new Map<string, HistoryRow>();
  const children = new Map<string, HistoryRow[]>();
  const byEvent = new Map<string, DeliveryJobRow[]>();
  const jobTargets = new Map<string, DeliveryJobRow[]>();
  const mailIds: string[] = [];
  const auditIds: string[] = [];
  for (const row of rows) {
    if (!row.k) continue;
    if (row.jobId) {
      const targets = byEvent.get(row.k) ?? [];
      jobTargets.set(row.jobId, targets);
      if (byEvent.has(row.k)) continue;
      byEvent.set(row.k, targets);
    }
    if (row.root === row.k) page.set(row.k, row);
    else {
      const siblings = children.get(row.root) ?? [];
      siblings.push(row);
      children.set(row.root, siblings);
    }
    if (row.mailId) mailIds.push(row.mailId);
    if (row.auditId) auditIds.push(row.auditId);
  }
  for (const job of readDeliveryJobs(chat, [...jobTargets.keys()]))
    jobTargets.get(job.id)?.push(job);
  const entries = new Map(readOutboxEntries(mail, mailIds).map((entry) => [entry.id, entry]));
  const audits = await readHistoryAudits(
    hub,
    auditIds,
    (eventId) =>
      (byEvent.get(`event:${eventId}`) ?? []).map(({ dispatchId, status, lastErrorCode }) => ({
        dispatchId,
        eventId,
        status: deliveryJobStatusSchema.parse(status),
        lastErrorCode,
      })),
    query.channelAlias,
  );
  const project = ({
    k,
    eventId,
    receivedAt,
    sourceKey,
    jobStatus,
    result,
    reason,
    bucket,
    mailId,
    auditId,
  }: HistoryRow) => ({
    key: k,
    eventId,
    receivedAt,
    sourceKey,
    jobStatus,
    result: !auditId && result === 'suppressed' ? auditStatusForSuppressionReason(reason) : result,
    bucket,
    audit: auditId ? (audits.get(auditId) ?? null) : null,
    mail: mailId ? (entries.get(mailId) ?? null) : null,
    deliveries: byEvent.get(k) ?? [],
  });
  const items = Array.from(page.values(), (root) => ({
    ...project(root),
    duplicates: (children.get(root.k) ?? []).map((row) => ({ ...project(row), duplicates: [] })),
  }));
  return {
    ok: true,
    items,
    total: counts.total,
    limit,
    offset,
    summary: {
      all: counts.allCount,
      delivered: counts.delivered,
      skipped: counts.skipped,
      processing: counts.processing,
      error: counts.error,
    },
  };
}
