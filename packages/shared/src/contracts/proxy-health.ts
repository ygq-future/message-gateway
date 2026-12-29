import { z } from 'zod';
import { PROXY_URL_MAX_LENGTH } from '../proxy';

export type ProxyHealthState = 'healthy' | 'unhealthy' | 'unknown';

export interface ProxyStatusEntry {
  /** Credential-redacted proxy URL used as the UI/monitoring key. */
  proxyUrl: string;
  state: ProxyHealthState;
  latencyMs: number;
  statusCode?: number;
  error?: string;
  lastCheckedAt: string | null;
  unhealthySince: string | null;
  consecutiveFailures: number;
  /** Short source labels referencing this proxy (e.g. `global`, `ai:OpenAI`, `mail:Gmail`). */
  sources: string[];
}

export interface SystemAlertSummary {
  at: string;
  kind:
    'proxy_down' | 'proxy_recovered' | 'mail_error' | 'mail_unreachable' | 'delivery_dead_letter';
  title: string;
  deliveredCount: number;
  failedCount: number;
  usedDirectFallback: boolean;
}

export interface ProxyHealthSnapshot {
  checkedAt: string | null;
  globalProxyUrl: string | null;
  entries: ProxyStatusEntry[];
  lastAlert: SystemAlertSummary | null;
}

export const proxyTestRequestSchema = z.object({
  proxyUrl: z.string().trim().max(PROXY_URL_MAX_LENGTH).nullable().optional(),
});
export type ProxyTestRequest = z.infer<typeof proxyTestRequestSchema>;

export const PROXY_UNAVAILABLE_CODE = 'proxy_unavailable' as const;
