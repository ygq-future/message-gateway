import { readDeliveryJobs, type ChatGatewayRuntime, type DeliveryJobRow } from '@mg/chat-gateway';
import { readOutboxEntries, type MailCollectorRuntime } from '@mg/mail-collector';
import type { MessageDeliveryQuery } from '@mg/shared';

// Page by event before loading payloads. A dispatch without an event ID still groups its bindings.
// A mixed outcome counts once in each applicable filter and once in the unfiltered total.
const PAGE_SQL = `
  WITH records AS MATERIALIZED (
    SELECT 'event:' || event_id AS groupKey, event_id AS eventId, created_at AS createdAt,
           id AS mailId, status AS mailStatus, NULL AS jobId, NULL AS jobStatus
    FROM push_outbox
    UNION ALL
    SELECT CASE WHEN nullif(event_id, '') IS NULL THEN 'dispatch:' || dispatch_id
                ELSE 'event:' || event_id END, nullif(event_id, ''), created_at,
           NULL, NULL, id, status
    FROM delivery_jobs
    WHERE ?1 IS NULL OR channel_alias = ?1
  ), grouped AS (
    SELECT groupKey, eventId, max(createdAt) AS latest,
           max(jobStatus = 'pending') AS pending, max(jobStatus = 'processing') AS processing,
           max(jobStatus = 'delivered') AS delivered, max(jobStatus = 'retrying') AS retrying,
           max(jobStatus = 'dead_letter') AS deadLetter,
           (?3 IS NULL OR max(jobStatus = ?3)) AS matches
    FROM records
    GROUP BY groupKey
    HAVING (?1 IS NULL OR count(jobId) > 0) AND (?2 IS NULL OR max(mailStatus = ?2))
  ), totals AS (
    SELECT count(*) AS allCount, count(*) FILTER (WHERE matches) AS total,
           total(pending) AS pending, total(processing) AS processing,
           total(delivered) AS delivered, total(retrying) AS retrying, total(deadLetter) AS deadLetter
    FROM grouped
  ), page AS (
    SELECT groupKey, eventId, latest FROM grouped WHERE matches
    ORDER BY latest DESC, groupKey DESC LIMIT ?4 OFFSET ?5
  )
  SELECT totals.*, page.groupKey, page.eventId, records.mailId, records.jobId
  FROM totals LEFT JOIN page ON true LEFT JOIN records ON records.groupKey = page.groupKey
  ORDER BY page.latest DESC, page.groupKey DESC
`;

interface PageRow {
  groupKey: string | null;
  eventId: string | null;
  mailId: string | null;
  jobId: string | null;
  allCount: number;
  total: number;
  pending: number;
  processing: number;
  delivered: number;
  retrying: number;
  deadLetter: number;
}

interface MessageGroup {
  key: string;
  eventId: string | null;
  mailId: string | null;
  deliveries: DeliveryJobRow[];
}

export function listMessageDeliveries(
  mail: MailCollectorRuntime,
  chat: ChatGatewayRuntime,
  { status, channelAlias, mailStatus, limit, offset }: MessageDeliveryQuery,
) {
  const rows = mail.db.client
    .query<PageRow, [string | null, string | null, string | null, number, number]>(PAGE_SQL)
    .all(channelAlias ?? null, mailStatus ?? null, status ?? null, limit, offset);
  // The aggregate produces a totals row even when the requested page is empty.
  const counts = rows[0];
  if (!counts) throw new Error('Missing message delivery totals');
  const groups = new Map<string, MessageGroup>();
  const mailIds: string[] = [];
  const jobGroups = new Map<string, MessageGroup>();
  for (const row of rows) {
    if (row.groupKey === null) continue;
    let group = groups.get(row.groupKey);
    if (!group) {
      group = { key: row.groupKey, eventId: row.eventId, mailId: null, deliveries: [] };
      groups.set(row.groupKey, group);
    }
    if (row.mailId !== null) {
      group.mailId = row.mailId;
      mailIds.push(row.mailId);
    }
    if (row.jobId !== null) jobGroups.set(row.jobId, group);
  }
  const entries = new Map(readOutboxEntries(mail, mailIds).map((entry) => [entry.id, entry]));
  for (const job of readDeliveryJobs(chat, [...jobGroups.keys()])) {
    jobGroups.get(job.id)?.deliveries.push(job);
  }
  return {
    ok: true,
    items: Array.from(groups.values(), ({ key, eventId, mailId, deliveries }) => ({
      key,
      eventId,
      mail: mailId === null ? null : (entries.get(mailId) ?? null),
      deliveries,
    })),
    total: counts.total,
    limit,
    offset,
    summary: {
      all: counts.allCount,
      pending: counts.pending,
      processing: counts.processing,
      delivered: counts.delivered,
      retrying: counts.retrying,
      deadLetter: counts.deadLetter,
    },
  };
}
