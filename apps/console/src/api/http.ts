import { withConsoleBasePath } from '../shared/base-path';

export type OutboxStatus = 'pending' | 'processing' | 'delivered' | 'failed';
export type OutboxHubStatus =
  | 'processing'
  | 'dispatched'
  | 'partial'
  | 'suppressed'
  | 'deduplicated'
  | 'unrouted'
  | 'failed'
  | 'legacy';
export type OutboxRetryMode = 'immediate' | 'replay';
export type OutboxPendingPhase = 'first' | 'retry';

export interface OutboxEntry {
  id: string;
  eventId: string;
  idempotencyKey: string;
  sourceKey: string;
  status: OutboxStatus;
  attemptCount: number;
  maxAttemptCount: number;
  nextAttemptAt: number;
  lastError: string | null;
  lastStatusCode: number | null;
  createdAt: string;
  updatedAt: string;
  deliveredAt: string | null;
  hubStatus: OutboxHubStatus | null;
  hubStatusReason: string | null;
  hubUpdatedAt: string | null;
  hubAttempt: number | null;
  retryable: boolean;
  retryMode: OutboxRetryMode | null;
  pendingPhase: OutboxPendingPhase | null;
  purgeable: boolean;
  title?: string;
  senderAddress?: string;
  occurredAt?: string;
}

export class HubApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly issues?: Array<{ path: string; message: string }>;
  readonly data?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    issues?: Array<{ path: string; message: string }>,
    code?: string,
    data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HubApiError';
    this.status = status;
    this.code = code;
    this.issues = issues;
    this.data = data;
  }
}

let unauthorizedListener: (() => void) | null = null;

export function setUnauthorizedListener(fn: (() => void) | null): void {
  unauthorizedListener = fn;
}

export function notifyUnauthorized(): void {
  unauthorizedListener?.();
}

export async function requestJson<T>(
  path: string,
  init?: RequestInit & {
    skipUnauthorizedEvent?: boolean;
    ignoreUnauthorizedCodes?: readonly string[];
  },
): Promise<T> {
  const { skipUnauthorizedEvent, ignoreUnauthorizedCodes, ...fetchInit } = init ?? {};
  const headers = new Headers(fetchInit.headers);
  if (fetchInit.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(withConsoleBasePath(path), {
    credentials: 'same-origin',
    ...fetchInit,
    headers,
  });

  let parsed: unknown = null;
  const rawText = await response.text();
  if (rawText.trim().length > 0) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  }

  const data =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  const code = data && typeof data.code === 'string' ? data.code : undefined;

  if (
    response.status === 401 &&
    !skipUnauthorizedEvent &&
    !(code !== undefined && ignoreUnauthorizedCodes?.includes(code))
  ) {
    unauthorizedListener?.();
  }

  if (!response.ok) {
    const errorMessage =
      data && typeof data.error === 'string' && data.error.trim().length > 0
        ? data.error
        : `HTTP ${response.status}`;
    const issues =
      data && Array.isArray(data.issues)
        ? (data.issues as Array<{ path: string; message: string }>)
        : undefined;
    throw new HubApiError(errorMessage, response.status, issues, code, data);
  }

  return parsed as T;
}

export function queryString(params: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  const serialized = query.toString();
  return serialized ? `?${serialized}` : '';
}

export function formatTimestamp(iso: string | null | undefined, locale: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}
