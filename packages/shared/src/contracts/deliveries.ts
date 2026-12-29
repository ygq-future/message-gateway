import { z } from 'zod';
import { MAIL_CONSOLE_DEFAULTS } from '../defaults';

export const pushProviderTypeSchema = z.enum(['qq_official', 'telegram']);
export type PushProviderType = z.infer<typeof pushProviderTypeSchema>;

/** Delivery target kind of one channel binding: QQ direct chat, QQ group, Telegram chat. */
export const pushTargetTypeSchema = z.enum(['c2c', 'group', 'chat']);
export type PushTargetType = z.infer<typeof pushTargetTypeSchema>;

export const deliveryJobStatusSchema = z.enum([
  'pending',
  'processing',
  'delivered',
  'retrying',
  'dead_letter',
]);
export type DeliveryJobStatus = z.infer<typeof deliveryJobStatusSchema>;

export const DELIVERY_STATUS_ORDER: ReadonlyArray<DeliveryJobStatus> = [
  'pending',
  'processing',
  'retrying',
  'delivered',
  'dead_letter',
];

export const mailOutboxStatusSchema = z.enum(['pending', 'processing', 'delivered', 'failed']);

export const messageDeliveryQuerySchema = z.object({
  status: deliveryJobStatusSchema.optional(),
  mailStatus: mailOutboxStatusSchema.optional(),
  eventId: z.string().trim().min(1).max(128).optional(),
  q: z.string().trim().max(500).optional(),
  bucket: z.enum(['delivered', 'skipped', 'processing', 'error']).optional(),
  sourceKey: z.string().trim().min(1).max(128).optional(),
  auditStatus: z.string().optional(),
  aiStatus: z.string().optional(),
  outcome: z.string().optional(),
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
  channelAlias: z.string().trim().min(1).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAIL_CONSOLE_DEFAULTS.outboxLimitMax)
    .default(MAIL_CONSOLE_DEFAULTS.outboxLimit),
  offset: z.coerce.number().int().nonnegative().default(0),
});
export type MessageDeliveryQuery = z.infer<typeof messageDeliveryQuerySchema>;

export const gatewayDeliveryStatusItemSchema = z.object({
  id: z.string().min(1),
  dispatchId: z.string().min(1),
  eventId: z.string().nullable(),
  channelAlias: z.string().min(1),
  bindingId: z.string().min(1),
  providerAccountId: z.string().min(1),
  providerAccountName: z.string().nullable().optional(),
  providerType: pushProviderTypeSchema,
  targetType: pushTargetTypeSchema,
  targetId: z.string().min(1),
  targetLabel: z.string().nullable().optional(),
  status: deliveryJobStatusSchema,
  attemptCount: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  nextAttemptAt: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  lastErrorCode: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  deliveredAt: z.string().nullable(),
  lastAttemptStartedAt: z.string().nullable().optional(),
  lastAttemptDurationMs: z.number().int().nonnegative().nullable().optional(),
  queueWaitMs: z.number().int().nonnegative().nullable().optional(),
  totalDurationMs: z.number().int().nonnegative().nullable().optional(),
});
export type GatewayDeliveryStatusItem = z.infer<typeof gatewayDeliveryStatusItemSchema>;

export const gatewayDeliveryLookupResponseSchema = z.object({
  ok: z.literal(true),
  deliveries: z.array(gatewayDeliveryStatusItemSchema),
});
export type GatewayDeliveryLookupResponse = z.infer<typeof gatewayDeliveryLookupResponseSchema>;
