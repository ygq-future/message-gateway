import { createHash } from 'node:crypto';
import {
  mailBodyHashesSchema,
  mailDedupSettingsSchema,
  type CanonicalEvent,
  type MailDedupMatch,
  type MailDedupSettings,
} from '@mg/shared';
import { and, eq, lte } from 'drizzle-orm';
import { MAIL_DEDUP_DEFAULTS } from '@mg/shared/contracts';
import { recordMailDuplicate } from '../audit/store';
import { mailBodyClaims, type WebhookHubDbHandle } from '../db';
import { readSetting, writeSetting } from '../settings';

const POLICY = 'internalMail.bodyDedup';
const DAILY = 'internalMail.bodyDedupDaily';
function policy(db: WebhookHubDbHandle): MailDedupSettings {
  const stored = readSetting(db, POLICY);
  return stored === undefined ? { ...MAIL_DEDUP_DEFAULTS } : mailDedupSettingsSchema.parse(stored);
}

function dayStart(now: number): number {
  return new Date(now).setHours(0, 0, 0, 0);
}

function todayCount(db: WebhookHubDbHandle, now: number): number {
  const value = readSetting(db, DAILY);
  if (
    value &&
    typeof value === 'object' &&
    'day' in value &&
    value.day === dayStart(now) &&
    'count' in value &&
    typeof value.count === 'number'
  )
    return value.count;
  return 0;
}

export function mailDedupSummary(db: WebhookHubDbHandle, now: number) {
  return { ok: true, settings: policy(db), todayCount: todayCount(db, now) };
}

export function saveMailDedup(db: WebhookHubDbHandle, settings: MailDedupSettings, now: number) {
  writeSetting(db, POLICY, settings, now);
}

export function clearMailDedup(db: WebhookHubDbHandle) {
  db.db.delete(mailBodyClaims).run();
}

function identify(event: CanonicalEvent, settings: MailDedupSettings) {
  const { accountId, bodyHashes } = event.metadata;
  if (!settings.enabled || typeof accountId !== 'string' || !accountId) return;
  const hashes = mailBodyHashesSchema.safeParse(bodyHashes);
  if (!hashes.success) return;
  const { scope, mode, stripForwardHeaders, windowMinutes } = settings;
  const digest = stripForwardHeaders
    ? hashes.data[mode === 'exact' ? 'exactUnquoted' : 'normalizedUnquoted']
    : hashes.data[mode];
  if (!digest) return;
  const group =
    scope === 'groups' ? settings.groups.find((g) => g.accountIds.includes(accountId)) : undefined;
  if (scope === 'groups' && !group) return;
  const members = group ? [...group.accountIds].sort() : scope === 'account' ? accountId : null;
  // Changing membership or the comparison rule starts an independent time window.
  const key = createHash('sha256')
    .update(JSON.stringify([scope, members, mode, stripForwardHeaders, windowMinutes, digest]))
    .digest('hex');
  return { key, accountId, groupName: group?.name };
}

function claim(
  db: WebhookHubDbHandle,
  event: CanonicalEvent,
  settings: MailDedupSettings,
  identity: NonNullable<ReturnType<typeof identify>>,
  now: number,
  generation: number,
): boolean {
  const { key, accountId, groupName } = identity;
  const { scope, mode, stripForwardHeaders, windowMinutes } = settings;
  return db.client.transaction(() => {
    db.db.delete(mailBodyClaims).where(lte(mailBodyClaims.expiresAt, now)).run();
    const first = db.db.select().from(mailBodyClaims).where(eq(mailBodyClaims.key, key)).get();
    if (!first) {
      db.db
        .insert(mailBodyClaims)
        .values({ key, accountId, eventId: event.eventId, expiresAt: now + windowMinutes * 60_000 })
        .run();
      return true;
    }
    // An outbox retry after the transport window is not a second forwarded copy. A replay with a
    // higher dispatch generation is a deliberate re-send of the same event, so it must not be
    // suppressed by the claim that event itself created.
    if (first.eventId === event.eventId) return generation > 0;
    writeSetting(db, DAILY, { day: dayStart(now), count: todayCount(db, now) + 1 }, now);
    if (settings.logDuplicates) {
      const match: MailDedupMatch = {
        firstEventId: first.eventId,
        firstAccountId: first.accountId,
        accountId,
        scope,
        mode,
        stripForwardHeaders,
        windowMinutes,
        ...(groupName ? { groupName } : {}),
      };
      recordMailDuplicate(db, event, match, now);
    }
    return false;
  })();
}

export interface MailDedupOptions {
  /** Dispatch generation from Mail; a higher generation may re-send an event it already claimed. */
  generation?: number;
}

export type MailDeduplicator = (
  event: CanonicalEvent,
  emit: () => Promise<void>,
  options?: MailDedupOptions,
) => Promise<'accepted' | 'deduplicated'>;

/** Wait for an identical in-flight message so a failed first attempt cannot discard its successor. */
export function createMailDeduplicator(
  db: WebhookHubDbHandle,
  now: () => number,
): MailDeduplicator {
  const active = new Map<string, Promise<void>>();
  return async (
    event: CanonicalEvent,
    emit: () => Promise<void>,
    options?: MailDedupOptions,
  ): Promise<'accepted' | 'deduplicated'> => {
    if (event.sourceType === 'email') {
      const settings = policy(db);
      const identity = identify(event, settings);
      delete event.metadata.bodyHashes;
      // Full IMAP replays deliberately bypass body deduplication so operators can re-run the
      // complete pipeline inside the active dedup window without overwriting original claims.
      if (identity && event.metadata.replay !== true) {
        const { key } = identity;
        let prior = active.get(key);
        while (prior) {
          await prior;
          prior = active.get(key);
        }
        if (!claim(db, event, settings, identity, now(), options?.generation ?? 0))
          return 'deduplicated';
        const done = Promise.withResolvers<void>();
        active.set(key, done.promise);
        try {
          await emit();
          return 'accepted';
        } catch (error) {
          db.db
            .delete(mailBodyClaims)
            .where(and(eq(mailBodyClaims.key, key), eq(mailBodyClaims.eventId, event.eventId)))
            .run();
          throw error;
        } finally {
          active.delete(key);
          done.resolve();
        }
      }
    }
    await emit();
    return 'accepted';
  };
}
