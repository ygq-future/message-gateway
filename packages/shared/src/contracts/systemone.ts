import { z } from 'zod';
import { proxyModeSchema, proxyUrlFieldSchema, type ProxyMode } from '../proxy';

export const SYSTEM_ONE_KINDS = [
  'otp_code',
  'verify_link',
  'security_alert',
  'delivery_pickup',
  'marketing_or_spam',
  'order_or_invoice',
  'dev_or_system',
  'other',
] as const;
export type SystemOneKind = (typeof SYSTEM_ONE_KINDS)[number];

export const SYSTEM_ONE_LIMITS = {
  baseUrlMaxChars: 2048,
  modelMaxChars: 200,
  apiKeyMaxChars: 4096,
  minTimeoutMs: 200,
  maxTimeoutMs: 15_000,
  testTextMaxChars: 8000,
} as const;

export const SYSTEM_ONE_DEFAULTS = {
  enabled: false,
  localFastPathEnabled: true,
  baseUrl: 'https://api.typesafe.ai/v1',
  model: 'jev-latest',
  timeoutMs: 1500,
  instantVerifyThreshold: 0.85,
  securityAlertThreshold: 0.8,
  routeSecurityAlerts: true,
  proxyMode: 'inherit' satisfies ProxyMode,
} as const;

export type SystemOneTestState = 'untested' | 'passed' | 'failed' | 'stale';

/** True when `baseUrl` targets loopback (`localhost`, `127.0.0.1`, `::1`), where self-hosted endpoints may omit an API key. */
export function isLocalSystemOneUrl(baseUrl: string): boolean {
  try {
    const { hostname } = new URL(baseUrl.trim());
    const normalized = hostname.toLowerCase();
    return (
      normalized === 'localhost' ||
      normalized === '127.0.0.1' ||
      normalized === '[::1]' ||
      normalized === '::1'
    );
  } catch {
    return false;
  }
}

const SYSTEM_ONE_BASE_URL_RE = /^https?:\/\/[^\s]+$/i;

export const systemOneBaseUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(SYSTEM_ONE_LIMITS.baseUrlMaxChars)
  .regex(SYSTEM_ONE_BASE_URL_RE, 'System One base URL must be an http:// or https:// URL');

export const systemOneSettingsInputSchema = z.strictObject({
  enabled: z.boolean().optional(),
  localFastPathEnabled: z.boolean().optional(),
  baseUrl: systemOneBaseUrlSchema.optional(),
  model: z.string().trim().min(1).max(SYSTEM_ONE_LIMITS.modelMaxChars).optional(),
  apiKey: z.string().trim().max(SYSTEM_ONE_LIMITS.apiKeyMaxChars).optional(),
  clearApiKey: z.boolean().optional(),
  timeoutMs: z
    .number()
    .int()
    .min(SYSTEM_ONE_LIMITS.minTimeoutMs)
    .max(SYSTEM_ONE_LIMITS.maxTimeoutMs)
    .optional(),
  instantVerifyThreshold: z.number().min(0).max(1).optional(),
  securityAlertThreshold: z.number().min(0).max(1).optional(),
  routeSecurityAlerts: z.boolean().optional(),
  proxyMode: proxyModeSchema.optional(),
  proxyUrl: proxyUrlFieldSchema.optional(),
});
export type SystemOneSettingsInput = z.infer<typeof systemOneSettingsInputSchema>;

export interface SystemOneSettingsView {
  enabled: boolean;
  localFastPathEnabled: boolean;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  timeoutMs: number;
  instantVerifyThreshold: number;
  securityAlertThreshold: number;
  routeSecurityAlerts: boolean;
  proxyMode: ProxyMode;
  proxyUrl: string | null;
  configVersion: number;
  testState: SystemOneTestState;
  qualified: boolean;
  lastTestAt: string | null;
  lastTestLatencyMs: number | null;
  lastTestModel: string | null;
  lastTestError: string | null;
}

export const systemOneProbeRequestSchema = z.strictObject({
  baseUrl: systemOneBaseUrlSchema.optional(),
  model: z.string().trim().min(1).max(SYSTEM_ONE_LIMITS.modelMaxChars).optional(),
  apiKey: z.string().trim().max(SYSTEM_ONE_LIMITS.apiKeyMaxChars).optional(),
  timeoutMs: z
    .number()
    .int()
    .min(SYSTEM_ONE_LIMITS.minTimeoutMs)
    .max(SYSTEM_ONE_LIMITS.maxTimeoutMs)
    .optional(),
  proxyMode: proxyModeSchema.optional(),
  proxyUrl: proxyUrlFieldSchema.optional(),
});
export type SystemOneProbeRequest = z.infer<typeof systemOneProbeRequestSchema>;

export interface SystemOneProbeResult {
  available: boolean;
  latencyMs: number;
  model?: string;
  instantVerifyProbability?: number;
  kind?: SystemOneKind;
  error?: string;
  persisted?: boolean;
  stale?: boolean;
}

export const systemOneTestRequestSchema = z.strictObject({
  title: z.string().max(500).default(''),
  content: z.string().min(1).max(SYSTEM_ONE_LIMITS.testTextMaxChars),
  sourceType: z.enum(['email', 'sms', 'webhook', 'custom']).default('email'),
  senderName: z.string().max(200).optional(),
  senderAddress: z.string().max(200).optional(),
});
export type SystemOneTestRequest = z.infer<typeof systemOneTestRequestSchema>;

export type FastPathLayer = 'local' | 'systemone';
export type FastPathReason =
  'trusted_otp' | 'systemone_instant_verify' | 'systemone_security_alert';

export interface SystemOneDecisionSummary {
  model: string;
  instantVerifyProbability: number;
  urgentSecurityProbability: number;
  kind: SystemOneKind;
  kindConfidence: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface SystemOneTestResult {
  layer: FastPathLayer | 'none';
  matched: boolean;
  reason?: FastPathReason;
  latencyMs: number;
  redactionMs?: number;
  apiLatencyMs?: number;
  decision?: SystemOneDecisionSummary;
  redactionTypes: string[];
  skippedSystemOne?: boolean;
  skipReason?: 'disabled' | 'untested';
  error?: string;
}

export interface FastPathSummary {
  layer: FastPathLayer;
  matched: boolean;
  reason?: FastPathReason;
  latencyMs: number;
  redactionMs?: number;
  apiLatencyMs?: number;
  model?: string;
  instantVerifyProbability?: number;
  urgentSecurityProbability?: number;
  kind?: SystemOneKind;
  kindConfidence?: number;
  error?: string;
}
