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

export const guardSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  threshold: z.number().min(0).max(1),
  idleMs: z.int().min(1000).max(86_400_000).nullable(),
  skipLabels: z
    .array(guardLabelSchema)
    .max(guardLabels.length)
    .refine((labels) => new Set(labels).size === labels.length)
    .optional(),
});

export type GuardSettings = z.infer<typeof guardSettingsSchema>;

export const defaultGuardSettings: GuardSettings = {
  enabled: false,
  threshold: 0.8,
  idleMs: 300_000,
};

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

export const GUARD_TEST_LIMIT = 2000;

export interface GuardTestResult {
  text: string;
  spans: RedactionSpanReport[];
}
