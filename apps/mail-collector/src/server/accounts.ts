import { encryptSecret } from '@mg/shared';
import { z } from 'zod';
import type { MailAccountRow } from './db';
import { mailProviderPresetSchema } from './presets';

export const MAIL_AUTH_TYPES = ['password', 'oauth2'] as const;
export type MailAuthType = (typeof MAIL_AUTH_TYPES)[number];

export const FIRST_SYNC_POLICY_VALUES = ['future_only', 'latest_n'] as const;

export const DEFAULT_POLL_INTERVAL_SECONDS = 300;
export const DEFAULT_BODY_MAX_CHARS = 8000;
export const DEFAULT_LATEST_N = 10;

const folderListSchema = z.array(z.string().trim().min(1)).min(1).max(50);

const accountFields = {
  name: z.string().trim().min(1).max(100),
  providerPreset: mailProviderPresetSchema.default('custom'),
  emailAddress: z.string().trim().min(1).max(320),
  imapHost: z.string().trim().min(1).max(255),
  imapPort: z.number().int().min(1).max(65535).default(993),
  imapSecure: z.boolean().default(true),
  username: z.string().trim().min(1).max(320),
  hubSourceKey: z.string().trim().min(1).max(100).default('mail-collector'),
  folders: folderListSchema.default(['INBOX']),
  pollIntervalSeconds: z.number().int().min(60).max(86_400).default(DEFAULT_POLL_INTERVAL_SECONDS),
  firstSyncPolicy: z.enum(FIRST_SYNC_POLICY_VALUES).default('future_only'),
  latestN: z.number().int().min(1).max(100).default(DEFAULT_LATEST_N),
  bodyMaxChars: z.number().int().min(500).max(200_000).default(DEFAULT_BODY_MAX_CHARS),
  enabled: z.boolean().default(true),
  authType: z.enum(MAIL_AUTH_TYPES).default('password'),
};

export const createMailAccountSchema = z.object({
  ...accountFields,
  password: z.string().min(1).max(500),
});

export type CreateMailAccountInput = z.infer<typeof createMailAccountSchema>;

export const updateMailAccountSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  providerPreset: mailProviderPresetSchema.optional(),
  emailAddress: z.string().trim().min(1).max(320).optional(),
  imapHost: z.string().trim().min(1).max(255).optional(),
  imapPort: z.number().int().min(1).max(65535).optional(),
  imapSecure: z.boolean().optional(),
  username: z.string().trim().min(1).max(320).optional(),
  hubSourceKey: z.string().trim().min(1).max(100).optional(),
  folders: folderListSchema.optional(),
  pollIntervalSeconds: z.number().int().min(60).max(86_400).optional(),
  firstSyncPolicy: z.enum(FIRST_SYNC_POLICY_VALUES).optional(),
  latestN: z.number().int().min(1).max(100).optional(),
  bodyMaxChars: z.number().int().min(500).max(200_000).optional(),
  enabled: z.boolean().optional(),
  authType: z.enum(MAIL_AUTH_TYPES).optional(),
  password: z.string().max(500).optional(),
});

export type UpdateMailAccountInput = z.infer<typeof updateMailAccountSchema>;

export function parseFoldersJson(raw: string): string[] {
  try {
    const parsed = folderListSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : ['INBOX'];
  } catch {
    return ['INBOX'];
  }
}

export function encryptMailAccountSecret(
  password: string,
  encryptKey: string,
  aad: string,
): string {
  return encryptSecret(JSON.stringify({ password }), encryptKey, aad);
}

export interface SanitizedMailAccount {
  id: string;
  name: string;
  providerPreset: string;
  emailAddress: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  username: string;
  authType: string;
  hasSecret: true;
  hubSourceKey: string;
  folders: string[];
  pollIntervalSeconds: number;
  firstSyncPolicy: string;
  latestN: number;
  bodyMaxChars: number;
  enabled: boolean;
  lastPolledAt: string | null;
  lastPollStatus: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export function sanitizeMailAccount(row: MailAccountRow): SanitizedMailAccount {
  return {
    id: row.id,
    name: row.name,
    providerPreset: row.providerPreset,
    emailAddress: row.emailAddress,
    imapHost: row.imapHost,
    imapPort: row.imapPort,
    imapSecure: row.imapSecure,
    username: row.username,
    authType: row.authType,
    hasSecret: true,
    hubSourceKey: row.hubSourceKey,
    folders: parseFoldersJson(row.foldersJson),
    pollIntervalSeconds: row.pollIntervalSeconds,
    firstSyncPolicy: row.firstSyncPolicy,
    latestN: row.latestN,
    bodyMaxChars: row.bodyMaxChars,
    enabled: row.enabled,
    lastPolledAt: row.lastPolledAt,
    lastPollStatus: row.lastPollStatus,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
