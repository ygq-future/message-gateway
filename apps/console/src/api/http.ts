import { withConsoleBasePath } from '../shared/base-path';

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

export type RequestInitWithAuth = RequestInit & {
  skipUnauthorizedEvent?: boolean;
  ignoreUnauthorizedCodes?: readonly string[];
};

let unauthorizedListener: (() => void) | null = null;

export function setUnauthorizedListener(fn: (() => void) | null): void {
  unauthorizedListener = fn;
}

function parseJsonObject(rawText: string): {
  parsed: unknown;
  data: Record<string, unknown> | undefined;
} {
  let parsed: unknown = null;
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
  return { parsed, data };
}

function throwApiError(
  response: Response,
  data: Record<string, unknown> | undefined,
  options: Pick<RequestInitWithAuth, 'skipUnauthorizedEvent' | 'ignoreUnauthorizedCodes'>,
): never {
  const code = data && typeof data.code === 'string' ? data.code : undefined;

  if (
    response.status === 401 &&
    !options.skipUnauthorizedEvent &&
    !(code !== undefined && options.ignoreUnauthorizedCodes?.includes(code))
  ) {
    unauthorizedListener?.();
  }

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

/**
 * Executes a same-origin console HTTP request, handling default JSON content headers,
 * unauthorized session notifications, and structured `HubApiError` parsing on non-2xx responses.
 */
export async function requestResponse(path: string, init?: RequestInitWithAuth): Promise<Response> {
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

  if (!response.ok) {
    const rawText = await response.text().catch(() => '');
    const { data } = parseJsonObject(rawText);
    throwApiError(response, data, { skipUnauthorizedEvent, ignoreUnauthorizedCodes });
  }

  return response;
}

export async function requestJson<T>(path: string, init?: RequestInitWithAuth): Promise<T> {
  const response = await requestResponse(path, init);
  const rawText = await response.text();
  const { parsed } = parseJsonObject(rawText);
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
