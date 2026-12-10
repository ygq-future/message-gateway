import { z } from 'zod';

export const CANONICAL_EVENT_SCHEMA_VERSION = 1 as const;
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

export const pushProviderTypeSchema = z.enum(['qq_official', 'telegram', 'onebot_v11']);
export type PushProviderType = z.infer<typeof pushProviderTypeSchema>;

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
  format: pushFormatSchema.default('markdown'),
  urgency: pushUrgencySchema.default('normal'),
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

export const channelAliasSummarySchema = z.object({
  alias: z.string().min(1),
  displayName: z.string().min(1),
  description: z.string().optional(),
  enabled: z.boolean(),
  bindingCount: z.number().int().nonnegative(),
  providers: z.array(pushProviderTypeSchema).default([]),
});
export type ChannelAliasSummary = z.infer<typeof channelAliasSummarySchema>;
export type ChannelAliasSummaryInput = z.input<typeof channelAliasSummarySchema>;

export const channelAliasListResponseSchema = z.object({
  ok: z.literal(true),
  channels: z.array(channelAliasSummarySchema),
});
export type ChannelAliasListResponse = z.infer<typeof channelAliasListResponseSchema>;
