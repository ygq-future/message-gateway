import { DEFAULT_PUSH } from '../defaults';
import { z } from 'zod';
import { CANONICAL_EVENT_SCHEMA_VERSION } from './mail-jobs';

export * from './internal';
export * from './mail-jobs';

const bodyDigest = z.string().regex(/^[a-f0-9]{64}$/);
export const mailBodyHashesSchema = z.object({
  exact: bodyDigest.optional(),
  normalized: bodyDigest.optional(),
  exactUnquoted: bodyDigest.optional(),
  normalizedUnquoted: bodyDigest.optional(),
});
export type MailBodyHashes = z.infer<typeof mailBodyHashesSchema>;

export const mailDedupSettingsSchema = z
  .strictObject({
    enabled: z.boolean(),
    mode: z.enum(['exact', 'normalized']),
    windowMinutes: z.number().int().min(1).max(10080),
    scope: z.enum(['all', 'account', 'groups']),
    groups: z.array(
      z.strictObject({
        name: z.string().trim().min(1).max(100),
        accountIds: z.array(z.string().trim().min(1)).min(2),
      }),
    ),
    stripForwardHeaders: z.boolean(),
    logDuplicates: z.boolean(),
  })
  .superRefine((value, ctx) => {
    if (value.scope === 'groups' && !value.groups.length)
      ctx.addIssue({ code: 'custom', path: ['groups'], message: 'At least one group is required' });
    const names = new Set<string>();
    const accounts = new Set<string>();
    for (const [index, group] of value.groups.entries()) {
      if (names.has(group.name))
        ctx.addIssue({
          code: 'custom',
          path: ['groups', index, 'name'],
          message: 'Duplicate group name',
        });
      names.add(group.name);
      for (const id of group.accountIds) {
        if (accounts.has(id))
          ctx.addIssue({
            code: 'custom',
            path: ['groups', index, 'accountIds'],
            message: 'A mailbox may belong to only one group',
          });
        accounts.add(id);
      }
    }
  });
export type MailDedupSettings = z.infer<typeof mailDedupSettingsSchema>;
export interface MailDedupMatch extends Pick<
  MailDedupSettings,
  'mode' | 'scope' | 'windowMinutes' | 'stripForwardHeaders'
> {
  firstEventId: string;
  firstAccountId: string;
  accountId: string;
  groupName?: string;
}

export const INTERNAL_REQUEST_ID_HEADER = 'x-request-id';

export const isoDateTimeSchema = z.iso.datetime({ offset: true });

export const sourceTypeSchema = z.enum(['email', 'sms', 'webhook', 'custom']);
export type SourceType = z.infer<typeof sourceTypeSchema>;

export const eventSenderSchema = z.object({
  name: z.string().min(1).optional(),
  address: z.string().min(1).optional(),
  platformId: z.string().min(1).optional(),
});
export type EventSender = z.infer<typeof eventSenderSchema>;

export const canonicalEventSchema = z.object({
  schemaVersion: z.literal(CANONICAL_EVENT_SCHEMA_VERSION),
  eventId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  sourceType: sourceTypeSchema,
  sourceKey: z.string().min(1),
  occurredAt: isoDateTimeSchema,
  receivedAt: isoDateTimeSchema,
  sender: eventSenderSchema,
  title: z.string(),
  content: z.string(),
  tags: z.array(z.string().min(1)).default([]),
  metadata: z.record(z.string(), z.unknown()).default({}),
});
export type CanonicalEvent = z.infer<typeof canonicalEventSchema>;
export type CanonicalEventInput = z.input<typeof canonicalEventSchema>;

export const eventIngestResponseSchema = z.object({
  ok: z.literal(true),
  eventId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  status: z.enum(['accepted', 'deduplicated']),
});
export type EventIngestResponse = z.infer<typeof eventIngestResponseSchema>;

/**
 * Optional extras on the ingest response. Older Hub builds omit them, so Mail treats a missing
 * `callbackPending` as "legacy Hub, no callback is coming" instead of waiting forever.
 */
export const eventIngestExtrasSchema = z.object({
  /** Hub accepted the event into its durable queue; the final status arrives by callback. */
  callbackPending: z.boolean().default(false),
  /** Hub persisted job id, used to correlate logs across services. */
  jobId: z.string().min(1).optional(),
  /** Queued position hint (0-based) for operator feedback. */
  queuePosition: z.number().int().nonnegative().optional(),
});
export type EventIngestExtras = z.infer<typeof eventIngestExtrasSchema>;

/** Ingest response as returned by current Hub builds: legacy fields plus optional async extras. */
export const eventIngestAcceptedResponseSchema = eventIngestResponseSchema.extend(
  eventIngestExtrasSchema.shape,
);
export type EventIngestAcceptedResponse = z.infer<typeof eventIngestAcceptedResponseSchema>;

export const pushProviderTypeSchema = z.enum(['qq_official', 'telegram', 'onebot_v11']);
export type PushProviderType = z.infer<typeof pushProviderTypeSchema>;

/** Delivery target kind of one channel binding: QQ direct chat, QQ group, Telegram chat. */
export const pushTargetTypeSchema = z.enum(['c2c', 'group', 'chat']);
export type PushTargetType = z.infer<typeof pushTargetTypeSchema>;

export const pushFormatSchema = z.enum(['markdown', 'text']);
export type PushFormat = z.infer<typeof pushFormatSchema>;

export const pushUrgencySchema = z.enum(['low', 'normal', 'high', 'critical']);
export type PushUrgency = z.infer<typeof pushUrgencySchema>;

export const pushDispatchRequestSchema = z.object({
  schemaVersion: z.literal(CANONICAL_EVENT_SCHEMA_VERSION).default(CANONICAL_EVENT_SCHEMA_VERSION),
  dispatchId: z.string().min(1),
  eventId: z.string().min(1).optional(),
  channelAlias: z.string().min(1),
  title: z.string().optional(),
  content: z.string().min(1),
  format: pushFormatSchema.default(DEFAULT_PUSH.format),
  urgency: pushUrgencySchema.default(DEFAULT_PUSH.urgency),
  metadata: z.record(z.string(), z.unknown()).default({}),
});
export type PushDispatchRequest = z.infer<typeof pushDispatchRequestSchema>;
export type PushDispatchRequestInput = z.input<typeof pushDispatchRequestSchema>;

export const pushDispatchDeliveryReceiptSchema = z.object({
  bindingId: z.string().min(1),
  deliveryJobId: z.string().min(1),
  providerType: pushProviderTypeSchema,
  status: z.enum(['queued', 'deduplicated']),
});
export type PushDispatchDeliveryReceipt = z.infer<typeof pushDispatchDeliveryReceiptSchema>;

export const pushDispatchResponseSchema = z.object({
  ok: z.literal(true),
  dispatchId: z.string().min(1),
  channelAlias: z.string().min(1),
  acceptedCount: z.number().int().nonnegative(),
  deduplicatedCount: z.number().int().nonnegative().default(0),
  deliveries: z.array(pushDispatchDeliveryReceiptSchema),
});
export type PushDispatchResponse = z.infer<typeof pushDispatchResponseSchema>;
export type PushDispatchResponseInput = z.input<typeof pushDispatchResponseSchema>;

/** One active delivery target of a channel alias, so Hub can show where a push really lands. */
export const channelTargetSummarySchema = z.object({
  targetType: pushTargetTypeSchema,
  targetId: z.string().min(1),
  /** Operator-authored binding label; null when the binding has none. */
  label: z.string().min(1).nullable().default(null),
  providerType: pushProviderTypeSchema,
  /** Push account that delivers to this target. */
  accountName: z.string().min(1),
});
export type ChannelTargetSummary = z.infer<typeof channelTargetSummarySchema>;
export type ChannelTargetSummaryInput = z.input<typeof channelTargetSummarySchema>;

export const channelAliasSummarySchema = z.object({
  alias: z.string().min(1),
  displayName: z.string().min(1),
  description: z.string().optional(),
  enabled: z.boolean(),
  bindingCount: z.number().int().nonnegative(),
  providers: z.array(pushProviderTypeSchema).default([]),
  /** Active bindings; empty when the alias has no reachable target yet. */
  targets: z.array(channelTargetSummarySchema).default([]),
});
export type ChannelAliasSummary = z.infer<typeof channelAliasSummarySchema>;
export type ChannelAliasSummaryInput = z.input<typeof channelAliasSummarySchema>;

export const channelAliasListResponseSchema = z.object({
  ok: z.literal(true),
  channels: z.array(channelAliasSummarySchema),
});
export type ChannelAliasListResponse = z.infer<typeof channelAliasListResponseSchema>;
