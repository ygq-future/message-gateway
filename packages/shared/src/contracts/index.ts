import { DEFAULT_PUSH } from '../defaults';
import { z } from 'zod';

/**
 * Disables Zod's `new Function()` JIT capability probe in strict-CSP browser environments
 * so DevTools does not log a CSP violation for the caught probe.
 */
export function enableZodJitless(): void {
  z.config({ jitless: true });
}
import { CANONICAL_EVENT_SCHEMA_VERSION } from './mail-jobs';

export * from './deliveries';
export * from './internal';
export * from './mail-jobs';
export * from './ai-config';
export * from './ai-policy';
export * from './guard';
export * from './systemone';
export * from './hub-defaults';
export * from './hub-types';
export * from './limits';
export * from './events';
export * from './backup';
export * from './proxy-health';
export * from './auth';
export * from './sources';
export * from './ai-routing';
export * from './audits';
export * from './chat';
export * from './mail';
export type { ProxyMode } from '../proxy';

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

import { mailHubOutcomeSchema } from './mail-jobs';

/** Ingest response returned by in-process Hub mail ingestion, carrying the terminal Hub outcome. */
export const eventIngestAcceptedResponseSchema = eventIngestResponseSchema.extend({
  hubOutcome: mailHubOutcomeSchema.optional(),
});
export type EventIngestAcceptedResponse = z.infer<typeof eventIngestAcceptedResponseSchema>;

import { pushProviderTypeSchema, pushTargetTypeSchema } from './deliveries';

export const pushFormatSchema = z.enum(['markdown', 'text']);
export type PushFormat = z.infer<typeof pushFormatSchema>;

export const pushUrgencySchema = z.enum(['low', 'normal', 'high', 'critical']);
export type PushUrgency = z.infer<typeof pushUrgencySchema>;

export const pushDispatchRequestSchema = z.object({
  schemaVersion: z.literal(CANONICAL_EVENT_SCHEMA_VERSION).default(CANONICAL_EVENT_SCHEMA_VERSION),
  dispatchId: z.string().min(1),
  eventId: z.string().min(1).optional(),
  channelAlias: z.string().min(1),
  /** Optional multi-target channel/group list dispatched atomically with physical-binding dedup. */
  channelAliases: z.array(z.string().min(1)).max(20).optional(),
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

export const targetBindingStatusSchema = z.enum([
  'active',
  'disabled',
  'provider_disabled',
  'invalid',
]);
export type TargetBindingStatus = z.infer<typeof targetBindingStatusSchema>;

export const channelKindSchema = z.enum(['destination', 'group', 'empty']);
export type ChannelKind = z.infer<typeof channelKindSchema>;

export const channelStatusSchema = z.enum(['active', 'disabled', 'empty', 'invalid']);
export type ChannelStatus = z.infer<typeof channelStatusSchema>;

/** One delivery target of a channel alias, so Hub can show where a push really lands. */
export const channelTargetSummarySchema = z.object({
  bindingId: z.string().min(1).optional(),
  providerAccountId: z.string().min(1).optional(),
  targetType: pushTargetTypeSchema,
  targetId: z.string().min(1),
  /** Operator-authored binding label; null when the binding has none. */
  label: z.string().min(1).nullable().default(null),
  providerType: pushProviderTypeSchema,
  /** Push account that delivers to this target. */
  accountName: z.string().min(1),
  isGroup: z.boolean().optional(),
  enabled: z.boolean().optional(),
  providerEnabled: z.boolean().optional(),
  status: targetBindingStatusSchema.optional(),
});
export type ChannelTargetSummary = z.infer<typeof channelTargetSummarySchema>;
export type ChannelTargetSummaryInput = z.input<typeof channelTargetSummarySchema>;

export const channelAliasSummarySchema = z.object({
  id: z.string().min(1).optional(),
  alias: z.string().min(1),
  displayName: z.string().min(1),
  description: z.string().optional(),
  enabled: z.boolean(),
  bindingCount: z.number().int().nonnegative(),
  activeBindingCount: z.number().int().nonnegative().optional(),
  providers: z.array(pushProviderTypeSchema).default([]),
  kind: channelKindSchema.optional(),
  hasGroupTarget: z.boolean().optional(),
  status: channelStatusSchema.optional(),
  /** Active bindings; empty when the alias has no reachable target yet. */
  targets: z.array(channelTargetSummarySchema).default([]),
  /** All bindings (including disabled or invalid) when requested for destination management. */
  allTargets: z.array(channelTargetSummarySchema).optional(),
});
export type ChannelAliasSummary = z.infer<typeof channelAliasSummarySchema>;
export type ChannelAliasSummaryInput = z.input<typeof channelAliasSummarySchema>;

export const channelAliasListResponseSchema = z.object({
  ok: z.literal(true),
  channels: z.array(channelAliasSummarySchema),
});
export type ChannelAliasListResponse = z.infer<typeof channelAliasListResponseSchema>;
