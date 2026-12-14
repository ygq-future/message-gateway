import { z } from 'zod';

/** Internal Mail Collector → Webhook Hub mailbox discovery contract (`GET /internal/v1/mailboxes`). */
export const mailboxSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  emailAddress: z.string().min(1),
  providerPreset: z.string().min(1),
  enabled: z.boolean(),
  folders: z.array(z.string().min(1)),
  pollIntervalSeconds: z.number().int().positive(),
  lastPolledAt: z.string().nullable(),
  lastPollStatus: z.string().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type MailboxSummary = z.infer<typeof mailboxSummarySchema>;

export const mailboxListResponseSchema = z.object({
  ok: z.literal(true),
  mailboxes: z.array(mailboxSummarySchema),
});
export type MailboxListResponse = z.infer<typeof mailboxListResponseSchema>;

/** Stable `sourceKey` emitted by Mail Collector and used for automatic internal source discovery. */
export const INTERNAL_MAIL_SOURCE_KEY = 'mail-collector';
