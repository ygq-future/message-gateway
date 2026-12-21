import { z } from 'zod';
import type { RedactionSpanReport } from './server/redaction/types';
import type { GuardEntityType } from './server/redaction/astrlink-guard/labels';

export const guardEntityByLabel = {
  url: 'URL',
  ip_address: 'IP',
  private_date: 'DATE',
  private_person: 'NAME',
  private_address: 'ADDRESS',
  email: 'EMAIL',
  phone: 'PHONE',
  account: 'ACCOUNT',
  payment_card: 'BANK_CARD',
  common_secret: 'SECRET',
} as const satisfies Record<string, GuardEntityType>;

export type GuardLabel = keyof typeof guardEntityByLabel;
export const guardLabels = Object.keys(guardEntityByLabel) as GuardLabel[];
export const guardLabelSchema = z.enum(guardLabels);

const REMOTE_URL_MAX_LENGTH = 512;

/**
 * Normalizes a custom external AstrLink Guard base URL. Accepts `http://` or `https://` URLs and
 * strips trailing slashes plus an optional `/detect` or `/health` path suffix so operators can
 * paste either the service origin or a full endpoint URL.
 */
export function normalizeGuardRemoteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > REMOTE_URL_MAX_LENGTH) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (pathname.endsWith('/detect')) {
    pathname = pathname.slice(0, -'/detect'.length);
  } else if (pathname.endsWith('/health')) {
    pathname = pathname.slice(0, -'/health'.length);
  }
  return `${parsed.origin}${pathname}`;
}

export const guardRemoteUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(REMOTE_URL_MAX_LENGTH)
  .transform((value, ctx) => {
    const normalized = normalizeGuardRemoteUrl(value);
    if (!normalized) {
      ctx.addIssue({
        code: 'custom',
        message: 'External AstrLink Guard URL must be a valid http:// or https:// base URL',
      });
      return z.NEVER;
    }
    return normalized;
  });

const optionalGuardRemoteUrlSchema = z.preprocess((value) => {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string' && value.trim().length === 0) return undefined;
  return value;
}, guardRemoteUrlSchema.optional());

export const guardSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  threshold: z.number().min(0).max(1),
  idleMs: z.int().min(1000).max(86_400_000).nullable(),
  skipLabels: z
    .array(guardLabelSchema)
    .max(guardLabels.length)
    .refine((labels) => new Set(labels).size === labels.length)
    .optional(),
  remoteUrl: optionalGuardRemoteUrlSchema,
});

export type GuardSettings = z.infer<typeof guardSettingsSchema>;

export const guardProbeRequestSchema = z.strictObject({
  remoteUrl: guardRemoteUrlSchema,
});

export interface GuardRemoteProbeResult {
  available: boolean;
  url: string;
  latencyMs: number;
  model?: string;
  variant?: string;
  error?: string;
}

export interface GuardStatus {
  settings: GuardSettings;
  state: 'missing' | 'downloading' | 'installed' | 'loading' | 'ready' | 'error';
  installed: boolean;
  receivedBytes: number;
  totalBytes: number;
  error: 'download' | 'verification' | 'load' | 'inference' | 'delete' | null;
}

export interface GuardInstallation {
  directory: string;
  files: { name: string; size: number; url: string }[];
}

export interface GuardTestResult {
  text: string;
  spans: RedactionSpanReport[];
}
