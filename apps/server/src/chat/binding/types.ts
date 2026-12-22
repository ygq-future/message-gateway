import type { PushProviderType, ServiceLogger } from '@mg/shared';
import type { PushErrorDiagnostic } from '../diagnostics';
import type {
  FetchLike,
  ProviderAccountRuntime,
  ProviderTargetType,
  PushProviderRegistry,
} from '../providers';

export const QQ_INTENT_GROUP_AND_C2C_EVENT = 1 << 25;

export type BindingSessionStatus =
  'starting' | 'listening' | 'matched' | 'expired' | 'cancelled' | 'failed';

export interface CapturedBindingTarget {
  targetType: ProviderTargetType;
  targetId: string;
  senderName: string | null;
  chatKind?: 'private' | 'group';
  rawEventType?: string;
  capturedAt: string;
}

export interface PublicBindingSession {
  id: string;
  providerAccountId: string;
  providerAccountName: string;
  providerType: PushProviderType;
  code: string;
  /** Operator-facing bind command (`BIND 123456`). */
  command: string;
  commandText: string;
  status: BindingSessionStatus;
  ttlSeconds: number;
  createdAt: string;
  expiresAt: string;
  remainingMs: number;
  /** Whole seconds left, rounded up for the live countdown. */
  remainingSeconds: number;
  matchedTarget: CapturedBindingTarget | null;
  error: string | null;
  diagnostic: PushErrorDiagnostic | null;
}

export interface BindingWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: unknown) => void,
  ): void;
  removeEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: unknown) => void,
  ): void;
}

export interface BindingWebSocketConnectOptions {
  proxy?: string;
}

export type BindingWebSocketFactory = (
  url: string,
  options?: BindingWebSocketConnectOptions,
) => BindingWebSocketLike;

type BunWebSocketConstructor = new (
  url: string,
  options?: BindingWebSocketConnectOptions,
) => BindingWebSocketLike;

export const defaultBindingWebSocketFactory: BindingWebSocketFactory = (url, options) => {
  const WsCtor = globalThis.WebSocket as unknown as BunWebSocketConstructor;
  if (options?.proxy) {
    return new WsCtor(url, { proxy: options.proxy });
  }
  return new WsCtor(url);
};

export interface BindingSessionManagerOptions {
  providers: PushProviderRegistry;
  fetch?: FetchLike;
  createWebSocket?: BindingWebSocketFactory;
  now?: () => number;
  generateCode?: () => string;
  defaultTtlMs?: number;
  qqHandshakeTimeoutMs?: number;
  telegramPollTimeoutSec?: number;
  telegramPollIntervalMs?: number;
  logger?: ServiceLogger;
  onSessionChange?: (session: PublicBindingSession) => void;
}

export interface StartBindingSessionInput {
  account: ProviderAccountRuntime;
  proxyUrl: string | null;
  ttlMs?: number;
}

export interface BindingResourceSnapshot {
  activeSessions: number;
  openSockets: number;
  activeTimers: number;
  activePollers: number;
}

export interface BindingListenerContext {
  readonly sessionId: string;
  readonly code: string;
  readonly expiresAtMs: number;
  readonly signal: AbortSignal;
  readonly providers: PushProviderRegistry;
  readonly fetchFn: FetchLike;
  readonly createWebSocket: BindingWebSocketFactory;
  readonly now: () => number;
  readonly qqHandshakeTimeoutMs: number;
  readonly telegramPollTimeoutSec: number;
  readonly telegramPollIntervalMs: number;
  readonly logger: ServiceLogger;
  isStopped(): boolean;
  markListening(): void;
  markMatched(target: CapturedBindingTarget): void;
  markExpired(): void;
  markFailed(error: string, diagnostic: PushErrorDiagnostic): void;
  registerTeardown(fn: () => void): void;
  trackSocket(ws: BindingWebSocketLike): void;
  untrackSocket(ws: BindingWebSocketLike): void;
  trackPoller(): void;
  untrackPoller(): void;
  scheduleTimeout(fn: () => void, delayMs: number): () => void;
  scheduleInterval(fn: () => void, intervalMs: number): void;
  sleep(delayMs: number): Promise<void>;
}

/**
 * Matches a 6-digit `BIND xxxxxx` command in plain or @-prefixed messages (case-insensitive on `BIND`).
 */
export function matchBindCommand(text: string, expectedCode: string): boolean {
  if (!text || !expectedCode) return false;
  const pattern = /(?:^|[\s>\]）),，。:：/])BIND\s+(\d{6})(?=$|[\s<[（(,，。:：])/gi;
  let match: RegExpExecArray | null = pattern.exec(text);
  while (match !== null) {
    if (match[1] === expectedCode) {
      return true;
    }
    match = pattern.exec(text);
  }
  return false;
}

export function isTerminalBindingStatus(status: BindingSessionStatus): boolean {
  return (
    status === 'matched' || status === 'expired' || status === 'cancelled' || status === 'failed'
  );
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

export function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
