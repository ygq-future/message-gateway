import { randomInt, randomUUID } from 'node:crypto';
import { createSilentLogger, type PushProviderType, type ServiceLogger } from '@mg/shared';
import { BINDING_DEFAULTS } from '../defaults';
import { translateProviderError, type PushErrorDiagnostic } from '../diagnostics';
import { PushDeliveryError, type FetchLike, type PushProviderRegistry } from '../providers';
import { runQqGatewayBindingListener } from './qq-listener';
import { runTelegramBindingPoller } from './telegram-listener';
import {
  defaultBindingWebSocketFactory,
  isTerminalBindingStatus,
  type BindingListenerContext,
  type BindingResourceSnapshot,
  type BindingSessionManagerOptions,
  type BindingSessionStatus,
  type BindingWebSocketFactory,
  type BindingWebSocketLike,
  type CapturedBindingTarget,
  type PublicBindingSession,
  type StartBindingSessionInput,
} from './types';

type ActiveTimerHandle = ReturnType<typeof setTimeout>;

interface InternalBindingSession {
  id: string;
  providerAccountId: string;
  providerAccountName: string;
  providerType: PushProviderType;
  code: string;
  commandText: string;
  status: BindingSessionStatus;
  ttlMs: number;
  createdAtMs: number;
  expiresAtMs: number;
  finishedAtMs: number | null;
  matchedTarget: CapturedBindingTarget | null;
  error: string | null;
  diagnostic: PushErrorDiagnostic | null;
  abortController: AbortController;
  teardownFns: Array<() => void>;
  tornDown: boolean;
}

function defaultGenerateBindCode(): string {
  return String(randomInt(BINDING_DEFAULTS.codeMin, BINDING_DEFAULTS.codeMax));
}

/**
 * On-demand temporary binding session engine.
 * Spawns ephemeral QQ Gateway WebSocket or Telegram `getUpdates` listeners on demand,
 * immediately closes sockets/pollers and clears timers on match, cancel, TTL expiry, or shutdown.
 */
export class BindingSessionManager {
  private readonly providers: PushProviderRegistry;
  private readonly fetchFn: FetchLike;
  private readonly createWebSocket: BindingWebSocketFactory;
  private readonly now: () => number;
  private readonly generateCode: () => string;
  private readonly defaultTtlMs: number;
  private readonly qqHandshakeTimeoutMs: number;
  private readonly telegramPollTimeoutSec: number;
  private readonly telegramPollIntervalMs: number;
  private readonly logger: ServiceLogger;
  private readonly onSessionChange: ((session: PublicBindingSession) => void) | undefined;

  private readonly sessions = new Map<string, InternalBindingSession>();
  private readonly activeSockets = new Set<BindingWebSocketLike>();
  private readonly activeTimers = new Set<ActiveTimerHandle>();
  private readonly activePollers = new Set<string>();

  constructor(options: BindingSessionManagerOptions) {
    this.providers = options.providers;
    this.fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
    this.createWebSocket = options.createWebSocket ?? defaultBindingWebSocketFactory;
    this.now = options.now ?? (() => Date.now());
    this.generateCode = options.generateCode ?? defaultGenerateBindCode;
    this.defaultTtlMs = options.defaultTtlMs ?? BINDING_DEFAULTS.ttlMs;
    this.qqHandshakeTimeoutMs =
      options.qqHandshakeTimeoutMs ?? BINDING_DEFAULTS.qqHandshakeTimeoutMs;
    this.telegramPollTimeoutSec =
      options.telegramPollTimeoutSec ?? BINDING_DEFAULTS.telegramPollTimeoutSec;
    this.telegramPollIntervalMs =
      options.telegramPollIntervalMs ?? BINDING_DEFAULTS.telegramPollIntervalMs;
    this.logger = options.logger ?? createSilentLogger('chat-gateway');
    this.onSessionChange = options.onSessionChange;
  }
  getResourceSnapshot(): BindingResourceSnapshot {
    let activeSessions = 0;
    for (const session of this.sessions.values()) {
      if (!isTerminalBindingStatus(session.status)) {
        activeSessions += 1;
      }
    }
    return {
      activeSessions,
      openSockets: this.activeSockets.size,
      activeTimers: this.activeTimers.size,
      activePollers: this.activePollers.size,
    };
  }

  private pruneExpiredRecords(): void {
    const cutoff = this.now() - BINDING_DEFAULTS.finishedSessionRetentionMs;
    for (const [id, session] of this.sessions) {
      if (session.finishedAtMs !== null && session.finishedAtMs < cutoff) {
        this.sessions.delete(id);
      }
    }
  }

  private toPublic(session: InternalBindingSession): PublicBindingSession {
    const remainingMs = isTerminalBindingStatus(session.status)
      ? 0
      : Math.max(0, session.expiresAtMs - this.now());
    return {
      id: session.id,
      providerAccountId: session.providerAccountId,
      providerAccountName: session.providerAccountName,
      providerType: session.providerType,
      code: session.code,
      command: session.commandText,
      commandText: session.commandText,
      status: session.status,
      ttlSeconds: Math.round(session.ttlMs / 1000),
      createdAt: new Date(session.createdAtMs).toISOString(),
      expiresAt: new Date(session.expiresAtMs).toISOString(),
      remainingMs,
      remainingSeconds: Math.ceil(remainingMs / 1000),
      matchedTarget: session.matchedTarget,
      error: session.error,
      diagnostic: session.diagnostic,
    };
  }

  private scheduleTimeout(
    session: InternalBindingSession,
    fn: () => void,
    delayMs: number,
  ): () => void {
    let cleared = false;
    const timer = setTimeout(() => {
      this.activeTimers.delete(timer);
      if (!cleared) fn();
    }, delayMs);
    this.activeTimers.add(timer);
    const cancel = () => {
      if (cleared) return;
      cleared = true;
      clearTimeout(timer);
      this.activeTimers.delete(timer);
    };
    session.teardownFns.push(cancel);
    return cancel;
  }

  private scheduleInterval(
    session: InternalBindingSession,
    fn: () => void,
    intervalMs: number,
  ): void {
    const timer = setInterval(fn, intervalMs);
    this.activeTimers.add(timer);
    session.teardownFns.push(() => {
      clearInterval(timer);
      this.activeTimers.delete(timer);
    });
  }

  private teardownSession(session: InternalBindingSession): void {
    if (session.tornDown) return;
    session.tornDown = true;
    session.abortController.abort();
    while (session.teardownFns.length > 0) {
      const fn = session.teardownFns.pop();
      try {
        fn?.();
      } catch {
        // Ignore teardown errors on already-closed handles.
      }
    }
    this.activePollers.delete(session.id);
  }

  private finishSession(
    session: InternalBindingSession,
    status: 'matched' | 'expired' | 'cancelled' | 'failed',
    details?: {
      matchedTarget?: CapturedBindingTarget;
      error?: string;
      diagnostic?: PushErrorDiagnostic;
    },
  ): void {
    if (isTerminalBindingStatus(session.status)) {
      this.teardownSession(session);
      return;
    }
    session.status = status;
    session.finishedAtMs = this.now();
    if (details?.matchedTarget) {
      session.matchedTarget = details.matchedTarget;
    }
    if (details?.error !== undefined) {
      session.error = details.error;
    }
    if (details?.diagnostic !== undefined) {
      session.diagnostic = details.diagnostic;
    }
    this.teardownSession(session);
    this.onSessionChange?.(this.toPublic(session));

    if (status === 'matched' && details?.matchedTarget) {
      this.logger.info('binding', 'Session matched target and closed listener', {
        sessionId: session.id,
        provider: session.providerType,
        account: session.providerAccountName,
        targetType: details.matchedTarget.targetType,
        targetId: details.matchedTarget.targetId,
        sender: details.matchedTarget.senderName ?? undefined,
      });
    } else if (status === 'failed') {
      this.logger.warn('binding', 'Session failed and closed listener', {
        sessionId: session.id,
        provider: session.providerType,
        account: session.providerAccountName,
        code: details?.diagnostic?.code,
        error: details?.error,
      });
    } else {
      this.logger.info('binding', `Session ${status} and closed listener`, {
        sessionId: session.id,
        provider: session.providerType,
        account: session.providerAccountName,
      });
    }
  }

  private createListenerContext(session: InternalBindingSession): BindingListenerContext {
    return {
      sessionId: session.id,
      code: session.code,
      expiresAtMs: session.expiresAtMs,
      signal: session.abortController.signal,
      providers: this.providers,
      fetchFn: this.fetchFn,
      createWebSocket: this.createWebSocket,
      now: this.now,
      qqHandshakeTimeoutMs: this.qqHandshakeTimeoutMs,
      telegramPollTimeoutSec: this.telegramPollTimeoutSec,
      telegramPollIntervalMs: this.telegramPollIntervalMs,
      logger: this.logger,
      isStopped: () => isTerminalBindingStatus(session.status) || session.tornDown,
      markListening: () => {
        if (session.status === 'starting') {
          session.status = 'listening';
          this.onSessionChange?.(this.toPublic(session));
          this.logger.info('binding', 'Session ready and listening for BIND command', {
            sessionId: session.id,
            provider: session.providerType,
            account: session.providerAccountName,
            command: session.commandText,
          });
        }
      },
      markMatched: (target) => {
        this.finishSession(session, 'matched', { matchedTarget: target });
      },
      markExpired: () => {
        this.finishSession(session, 'expired');
      },
      markFailed: (error, diagnostic) => {
        this.finishSession(session, 'failed', { error, diagnostic });
      },
      registerTeardown: (fn) => {
        if (session.tornDown) {
          fn();
          return;
        }
        session.teardownFns.push(fn);
      },
      trackSocket: (ws) => {
        this.activeSockets.add(ws);
      },
      untrackSocket: (ws) => {
        this.activeSockets.delete(ws);
      },
      trackPoller: () => {
        this.activePollers.add(session.id);
      },
      untrackPoller: () => {
        this.activePollers.delete(session.id);
      },
      scheduleTimeout: (fn, delayMs) => this.scheduleTimeout(session, fn, delayMs),
      scheduleInterval: (fn, intervalMs) => {
        this.scheduleInterval(session, fn, intervalMs);
      },
      sleep: (delayMs) => this.sleepWithSession(session, delayMs),
    };
  }

  startSession(input: StartBindingSessionInput): PublicBindingSession {
    this.pruneExpiredRecords();

    // Cancel any existing active binding session for this account to prevent duplicate listeners / TG 409.
    for (const existing of this.sessions.values()) {
      if (
        existing.providerAccountId === input.account.id &&
        !isTerminalBindingStatus(existing.status)
      ) {
        this.finishSession(existing, 'cancelled');
      }
    }

    const ttlMs = input.ttlMs ?? this.defaultTtlMs;
    const nowMs = this.now();
    const code = this.generateCode();
    const session: InternalBindingSession = {
      id: randomUUID(),
      providerAccountId: input.account.id,
      providerAccountName: input.account.name,
      providerType: input.account.providerType,
      code,
      commandText: `BIND ${code}`,
      status: 'starting',
      ttlMs,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs,
      finishedAtMs: null,
      matchedTarget: null,
      error: null,
      diagnostic: null,
      abortController: new AbortController(),
      teardownFns: [],
      tornDown: false,
    };

    this.sessions.set(session.id, session);
    this.logger.info('binding', 'Started temporary binding session', {
      sessionId: session.id,
      provider: session.providerType,
      account: session.providerAccountName,
      command: session.commandText,
      ttlSec: Math.round(ttlMs / 1000),
      proxy: input.proxyUrl ? 'configured' : 'direct',
    });

    this.scheduleTimeout(
      session,
      () => {
        if (!isTerminalBindingStatus(session.status)) {
          this.finishSession(session, 'expired');
        }
      },
      ttlMs,
    );

    const ctx = this.createListenerContext(session);
    if (input.account.providerType === 'qq_official') {
      void runQqGatewayBindingListener(ctx, input.account, input.proxyUrl);
    } else if (input.account.providerType === 'telegram') {
      void runTelegramBindingPoller(ctx, input.account, input.proxyUrl);
    } else {
      const err = new PushDeliveryError(
        `Temporary binding listener is not supported for provider "${String(input.account.providerType)}"`,
        { code: 'BINDING_UNSUPPORTED_PROVIDER', retryable: false },
      );
      this.finishSession(session, 'failed', {
        error: err.message,
        diagnostic: translateProviderError(input.account.providerType, err),
      });
    }

    return this.toPublic(session);
  }

  getSession(id: string): PublicBindingSession | null {
    this.pruneExpiredRecords();
    const session = this.sessions.get(id);
    if (!session) return null;
    if (!isTerminalBindingStatus(session.status) && this.now() >= session.expiresAtMs) {
      this.finishSession(session, 'expired');
    }
    return this.toPublic(session);
  }

  listSessions(providerAccountId?: string): PublicBindingSession[] {
    this.pruneExpiredRecords();
    const result: PublicBindingSession[] = [];
    for (const session of this.sessions.values()) {
      if (providerAccountId && session.providerAccountId !== providerAccountId) continue;
      if (!isTerminalBindingStatus(session.status) && this.now() >= session.expiresAtMs) {
        this.finishSession(session, 'expired');
      }
      result.push(this.toPublic(session));
    }
    result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return result;
  }

  cancelSession(id: string): PublicBindingSession | null {
    const session = this.sessions.get(id);
    if (!session) return null;
    if (!isTerminalBindingStatus(session.status)) {
      this.finishSession(session, 'cancelled');
    }
    return this.toPublic(session);
  }

  closeAll(): void {
    for (const session of this.sessions.values()) {
      if (!isTerminalBindingStatus(session.status)) {
        this.finishSession(session, 'cancelled');
      } else {
        this.teardownSession(session);
      }
    }
  }

  private sleepWithSession(session: InternalBindingSession, delayMs: number): Promise<void> {
    if (isTerminalBindingStatus(session.status) || session.tornDown || delayMs <= 0) {
      return Promise.resolve();
    }
    let settled = false;
    let resolveFn: (() => void) | null = null;
    const promise = new Promise<void>((resolve) => {
      resolveFn = resolve;
    });
    const done = () => {
      if (settled) return;
      settled = true;
      resolveFn?.();
    };
    const timer = setTimeout(() => {
      this.activeTimers.delete(timer);
      done();
    }, delayMs);
    this.activeTimers.add(timer);
    session.teardownFns.push(() => {
      clearTimeout(timer);
      this.activeTimers.delete(timer);
      done();
    });
    return promise;
  }
}

export * from './types';
