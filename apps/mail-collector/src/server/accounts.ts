import { encryptSecret } from '@mg/shared';
import { z } from 'zod';
import type { MailAccountRow } from './db';
import { MAIL_PROVIDER_PRESETS, mailProviderPresetSchema } from './presets';
import {
  DEFAULT_MAIL_PROXY_MODE,
  MAIL_PROXY_MODES,
  mailProxyUrlSchema,
  normalizeMailProxyUrl,
  type MailProxyMode,
} from './proxy';

export const MAIL_AUTH_TYPES = ['password', 'oauth2'] as const;
export type MailAuthType = (typeof MAIL_AUTH_TYPES)[number];

export const FIRST_SYNC_POLICY_VALUES = ['future_only', 'latest_n'] as const;

export const DEFAULT_POLL_INTERVAL_SECONDS = 300;
export const DEFAULT_BODY_MAX_CHARS = 8000;
export const DEFAULT_LATEST_N = 10;

const folderListSchema = z.array(z.string().trim().min(1)).min(1).max(50);

const PRESET_HOSTS: Record<string, string> = Object.fromEntries(
  MAIL_PROVIDER_PRESETS.map((preset) => [preset.id, preset.host]),
);

const accountFields = {
  name: z.string().trim().min(1).max(100).optional(),
  providerPreset: mailProviderPresetSchema.default('custom'),
  emailAddress: z.string().trim().min(1).max(320),
  /** Optional for presets that ship an IMAP host; required for custom servers. */
  imapHost: z.string().trim().min(1).max(255).optional(),
  imapPort: z.number().int().min(1).max(65535).default(993),
  imapSecure: z.boolean().default(true),
  username: z.string().trim().min(1).max(320).optional(),
  folders: folderListSchema.default(['INBOX']),
  pollIntervalSeconds: z.number().int().min(60).max(86_400).default(DEFAULT_POLL_INTERVAL_SECONDS),
  firstSyncPolicy: z.enum(FIRST_SYNC_POLICY_VALUES).default('future_only'),
  latestN: z.number().int().min(1).max(100).default(DEFAULT_LATEST_N),
  bodyMaxChars: z.number().int().min(500).max(200_000).default(DEFAULT_BODY_MAX_CHARS),
  enabled: z.boolean().default(true),
  authType: z.enum(MAIL_AUTH_TYPES).default('password'),
  proxyMode: z.enum(MAIL_PROXY_MODES).optional(),
  proxyUrl: z.union([mailProxyUrlSchema, z.literal(''), z.null()]).optional(),
};

/**
 * Google shows app passwords as four space-separated groups, but IMAP only accepts the
 * 16-character value. Copy/paste therefore commonly reaches us with spaces; strip all
 * whitespace for Gmail only so passwords of other providers are left untouched.
 */
export function normalizeMailSecret(providerPreset: string, password: string): string {
  const trimmed = password.trim();
  return providerPreset === 'gmail' ? trimmed.replace(/\s+/g, '') : trimmed;
}

export const createMailAccountSchema = z
  .object({
    ...accountFields,
    password: z
      .string()
      .max(500)
      .refine((value) => value.trim().length > 0, 'Mailbox credential is required'),
  })
  .superRefine((value, ctx) => {
    if (value.imapHost === undefined && !PRESET_HOSTS[value.providerPreset]) {
      ctx.addIssue({
        code: 'custom',
        path: ['imapHost'],
        message: 'IMAP host is required for a custom mail server',
      });
    }
    if (value.proxyMode === 'custom' && !value.proxyUrl) {
      ctx.addIssue({
        code: 'custom',
        path: ['proxyUrl'],
        message: 'Proxy URL is required when a custom proxy is selected',
      });
    }
  })
  .transform((value) => {
    const imapHost = value.imapHost ?? PRESET_HOSTS[value.providerPreset] ?? '';
    const proxyMode = value.proxyMode ?? (value.proxyUrl ? 'custom' : DEFAULT_MAIL_PROXY_MODE);
    return {
      ...value,
      name: value.name ?? value.emailAddress,
      username: value.username ?? value.emailAddress,
      imapHost,
      proxyMode,
      proxyUrl: proxyMode === 'custom' ? normalizeMailProxyUrl(value.proxyUrl ?? '') : null,
      password: normalizeMailSecret(value.providerPreset, value.password),
    };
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
  folders: folderListSchema.optional(),
  pollIntervalSeconds: z.number().int().min(60).max(86_400).optional(),
  firstSyncPolicy: z.enum(FIRST_SYNC_POLICY_VALUES).optional(),
  latestN: z.number().int().min(1).max(100).optional(),
  bodyMaxChars: z.number().int().min(500).max(200_000).optional(),
  enabled: z.boolean().optional(),
  authType: z.enum(MAIL_AUTH_TYPES).optional(),
  proxyMode: z.enum(MAIL_PROXY_MODES).optional(),
  proxyUrl: z.union([mailProxyUrlSchema, z.literal(''), z.null()]).optional(),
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
  folders: string[];
  pollIntervalSeconds: number;
  firstSyncPolicy: string;
  latestN: number;
  bodyMaxChars: number;
  enabled: boolean;
  proxyMode: MailProxyMode;
  proxyUrl: string | null;
  lastPolledAt: string | null;
  lastPollStatus: string | null;
  lastError: string | null;
  lastErrorCode: string | null;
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
    folders: parseFoldersJson(row.foldersJson),
    pollIntervalSeconds: row.pollIntervalSeconds,
    firstSyncPolicy: row.firstSyncPolicy,
    latestN: row.latestN,
    bodyMaxChars: row.bodyMaxChars,
    enabled: row.enabled,
    proxyMode: row.proxyMode as MailProxyMode,
    proxyUrl: row.proxyUrl,
    lastPolledAt: row.lastPolledAt,
    lastPollStatus: row.lastPollStatus,
    lastError: row.lastError,
    lastErrorCode: row.lastErrorCode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
