import { z } from 'zod';
import { MAIL_CONSOLE_DEFAULTS } from '../defaults';

export const pushProviderTypeSchema = z.enum(['qq_official', 'telegram', 'onebot_v11']);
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

export const mailOutboxStatusSchema = z.enum(['pending', 'processing', 'delivered', 'failed']);

export const messageDeliveryQuerySchema = z.object({
  status: deliveryJobStatusSchema.optional(),
  mailStatus: mailOutboxStatusSchema.optional(),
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
});
export type GatewayDeliveryStatusItem = z.infer<typeof gatewayDeliveryStatusItemSchema>;

export const gatewayDeliveryLookupResponseSchema = z.object({
  ok: z.literal(true),
  deliveries: z.array(gatewayDeliveryStatusItemSchema),
});
export type GatewayDeliveryLookupResponse = z.infer<typeof gatewayDeliveryLookupResponseSchema>;

export const gatewayOverviewSummarySchema = z.object({
  ok: z.literal(true),
  providers: z.object({
    total: z.number().int().nonnegative(),
    enabled: z.number().int().nonnegative(),
  }),
  channels: z.object({
    total: z.number().int().nonnegative(),
    enabled: z.number().int().nonnegative(),
    activeBindings: z.number().int().nonnegative(),
  }),
  deliveries: z.object({
    deliveredToday: z.number().int().nonnegative(),
    totalDelivered: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    processing: z.number().int().nonnegative(),
    retrying: z.number().int().nonnegative(),
    deadLetter: z.number().int().nonnegative(),
  }),
  quota: z.object({
    date: z.string(),
    dailyLimit: z.number().int().nonnegative(),
    warningThreshold: z.number().int().nonnegative(),
    items: z.array(
      z.object({
        providerAccountId: z.string(),
        targetType: z.string(),
        targetId: z.string(),
        targetLabel: z.string().nullable().optional(),
        sentCount: z.number().int().nonnegative(),
        dailyLimit: z.number().int().nonnegative(),
        warningTriggered: z.boolean(),
      }),
    ),
  }),
});
export type GatewayOverviewSummary = z.infer<typeof gatewayOverviewSummarySchema>;
