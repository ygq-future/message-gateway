import { BINDING_DEFAULTS } from '../../defaults';
import { translateProviderError } from '../diagnostics';
import {
  PushDeliveryError,
  QqOfficialPushProvider,
  buildFetchInit,
  isAbortOrTimeoutError,
  qqOfficialConfigSchema,
  qqOfficialSecretSchema,
  resolveQqApiBaseUrl,
  type ProviderAccountRuntime,
  type QqOfficialAccountConfig,
  type QqOfficialAccountSecret,
} from '../providers';
import {
  QQ_INTENT_GROUP_AND_C2C_EVENT,
  asRecord,
  matchBindCommand,
  readNonEmptyString,
  type BindingListenerContext,
  type BindingWebSocketLike,
} from './types';

function readMessageEventData(event: unknown): string | null {
  if (typeof event === 'string') return event;
  if (event && typeof event === 'object' && 'data' in event) {
    const { data } = event;
    if (typeof data === 'string') return data;
    if (data instanceof ArrayBuffer) {
      return new TextDecoder().decode(data);
    }
    if (ArrayBuffer.isView(data)) {
      return new TextDecoder().decode(data);
    }
  }
  return null;
}

async function fetchQqGatewayUrl(
  ctx: BindingListenerContext,
  config: QqOfficialAccountConfig,
  accessToken: string,
  proxyUrl: string | null,
): Promise<string> {
  const endpoint = `${resolveQqApiBaseUrl(config)}/gateway`;
  const startedAt = ctx.now();
  ctx.logger.info('binding:qq', 'Requesting QQ Gateway WSS endpoint', {
    sessionId: ctx.sessionId,
    endpoint,
    sandbox: Boolean(config.sandbox),
    proxy: proxyUrl ? 'configured' : 'direct',
  });

  let response: Response;
  try {
    response = await ctx.fetchFn(
      endpoint,
      buildFetchInit(
        {
          method: 'GET',
          headers: {
            Authorization: `QQBot ${accessToken}`,
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(ctx.qqHandshakeTimeoutMs)]),
        },
        proxyUrl,
      ),
    );
  } catch (err) {
    throw new PushDeliveryError(
      isAbortOrTimeoutError(err)
        ? 'QQ Bot GET /gateway request timed out'
        : `QQ Bot GET /gateway network error: ${err instanceof Error ? err.message : String(err)}`,
      {
        code: isAbortOrTimeoutError(err) ? 'QQ_WS_TIMEOUT' : 'QQ_WS_NETWORK_ERROR',
        retryable: true,
        cause: err,
      },
    );
  }

  const text = await response.text();
  let body: { url?: unknown; code?: unknown; message?: unknown } | null = null;
  if (text.trim().length > 0) {
    try {
      body = JSON.parse(text) as { url?: unknown; code?: unknown; message?: unknown };
    } catch {
      body = null;
    }
  }

  if (!response.ok || !body || typeof body.url !== 'string' || body.url.trim().length === 0) {
    const providerCode =
      typeof body?.code === 'number' && Number.isFinite(body.code) ? body.code : undefined;
    const msg =
      typeof body?.message === 'string' && body.message.trim().length > 0
        ? body.message.trim()
        : `QQ Bot GET /gateway failed with HTTP ${response.status}`;
    throw new PushDeliveryError(msg, {
      code: providerCode !== undefined ? `QQ_API_${providerCode}` : `QQ_HTTP_${response.status}`,
      retryable: response.status >= 500 || response.status === 429,
      httpStatus: response.status,
      providerCode,
    });
  }
  ctx.logger.info('binding:qq', 'Acquired QQ Gateway WSS endpoint', {
    sessionId: ctx.sessionId,
    gatewayUrl: body.url.trim(),
    latencyMs: Math.max(0, ctx.now() - startedAt),
  });
  return body.url.trim();
}

/**
 * Runs an ephemeral Tencent Official QQ Bot WebSocket Gateway listener (`op=10` Hello → `op=2` Identify
 * + `op=1` Heartbeat) subscribing to `GROUP_AND_C2C_EVENT` (`1 << 25`) with optional HTTP/HTTPS proxy.
 */
export async function runQqGatewayBindingListener(
  ctx: BindingListenerContext,
  account: ProviderAccountRuntime,
  proxyUrl: string | null,
): Promise<void> {
  let config: QqOfficialAccountConfig;
  let secret: QqOfficialAccountSecret;
  try {
    config = qqOfficialConfigSchema.parse(account.config);
    secret = qqOfficialSecretSchema.parse(account.secret);
  } catch (err) {
    ctx.markFailed(
      err instanceof Error ? err.message : String(err),
      translateProviderError('qq_official', err),
    );
    return;
  }

  let accessToken: string;
  let gatewayUrl: string;
  try {
    const provider = ctx.providers.get('qq_official');
    if (!(provider instanceof QqOfficialPushProvider)) {
      throw new PushDeliveryError('QQ Official Bot provider is not available', {
        code: 'PROVIDER_NOT_REGISTERED',
        retryable: false,
      });
    }

    const tokenStart = ctx.now();
    accessToken = await provider.resolveAccessToken(
      account.id,
      config,
      secret,
      proxyUrl,
      AbortSignal.any([ctx.signal, AbortSignal.timeout(ctx.qqHandshakeTimeoutMs)]),
    );
    ctx.logger.info('binding:qq', 'Resolved QQ access token', {
      sessionId: ctx.sessionId,
      appId: config.appId,
      latencyMs: Math.max(0, ctx.now() - tokenStart),
    });
    if (ctx.isStopped()) return;

    gatewayUrl = await fetchQqGatewayUrl(ctx, config, accessToken, proxyUrl);
  } catch (err) {
    if (ctx.isStopped()) return;
    ctx.markFailed(
      err instanceof Error ? err.message : String(err),
      translateProviderError('qq_official', err),
    );
    return;
  }

  if (ctx.isStopped()) return;

  let ws: BindingWebSocketLike;
  try {
    ws = ctx.createWebSocket(gatewayUrl, proxyUrl ? { proxy: proxyUrl } : undefined);
  } catch (err) {
    const wrapped = new PushDeliveryError(
      `Failed to connect QQ Gateway WebSocket: ${err instanceof Error ? err.message : String(err)}`,
      { code: 'QQ_WS_NETWORK_ERROR', retryable: true, cause: err },
    );
    ctx.markFailed(wrapped.message, translateProviderError('qq_official', wrapped));
    return;
  }

  ctx.trackSocket(ws);
  let lastSeq: number | null = null;
  let heartbeatStarted = false;
  let readyReceived = false;

  const cancelHandshakeTimeout = ctx.scheduleTimeout(() => {
    if (readyReceived || ctx.isStopped()) return;
    const err = new PushDeliveryError(
      `QQ Gateway WebSocket did not receive READY within ${Math.round(ctx.qqHandshakeTimeoutMs / 1000)}s`,
      { code: 'QQ_WS_TIMEOUT', retryable: true },
    );
    ctx.markFailed(err.message, translateProviderError('qq_official', err));
  }, ctx.qqHandshakeTimeoutMs);

  const sendJson = (payload: Record<string, unknown>): void => {
    if (ctx.isStopped()) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Socket close handler reports connection failure if not already terminal.
    }
  };

  const onMessage = (event: unknown): void => {
    if (ctx.isStopped()) return;
    const raw = readMessageEventData(event);
    if (!raw) return;

    let frame: { op?: unknown; s?: unknown; t?: unknown; d?: unknown };
    try {
      frame = JSON.parse(raw) as { op?: unknown; s?: unknown; t?: unknown; d?: unknown };
    } catch {
      return;
    }

    if (typeof frame.s === 'number' && Number.isFinite(frame.s)) {
      lastSeq = frame.s;
    }

    const op = typeof frame.op === 'number' ? frame.op : -1;

    if (op === 10) {
      const helloData = asRecord(frame.d);
      const rawInterval = helloData?.heartbeat_interval;
      const intervalMs =
        typeof rawInterval === 'number' && Number.isFinite(rawInterval) && rawInterval > 0
          ? rawInterval
          : BINDING_DEFAULTS.qqHeartbeatFallbackMs;

      ctx.logger.info('binding:qq', 'Received op=10 Hello, sending op=2 Identify', {
        sessionId: ctx.sessionId,
        heartbeatIntervalMs: intervalMs,
        intents: QQ_INTENT_GROUP_AND_C2C_EVENT,
      });

      sendJson({
        op: 2,
        d: {
          token: `QQBot ${accessToken}`,
          intents: QQ_INTENT_GROUP_AND_C2C_EVENT,
          shard: [0, 1],
          properties: {
            $os: process.platform,
            $browser: 'message-gateway',
            $device: 'message-gateway',
          },
        },
      });

      if (!heartbeatStarted) {
        heartbeatStarted = true;
        ctx.scheduleInterval(() => {
          if (!ctx.isStopped()) {
            ctx.logger.debug('binding:qq', 'Sending op=1 Heartbeat', {
              sessionId: ctx.sessionId,
              seq: lastSeq,
            });
            sendJson({ op: 1, d: lastSeq });
          }
        }, intervalMs);
      }
      return;
    }

    if (op === 11) {
      ctx.logger.debug('binding:qq', 'Received op=11 Heartbeat ACK', {
        sessionId: ctx.sessionId,
      });
      return;
    }

    if (op === 1) {
      sendJson({ op: 1, d: lastSeq });
      return;
    }

    if (op === 9) {
      const err = new PushDeliveryError(
        'QQ Gateway rejected Identify payload (op=9 Invalid Session)',
        {
          code: 'QQ_WS_INVALID_SESSION',
          retryable: false,
        },
      );
      ctx.markFailed(err.message, translateProviderError('qq_official', err));
      return;
    }

    if (op === 7) {
      const err = new PushDeliveryError('QQ Gateway requested reconnect (op=7)', {
        code: 'QQ_WS_RECONNECT',
        retryable: true,
      });
      ctx.markFailed(err.message, translateProviderError('qq_official', err));
      return;
    }

    if (op !== 0) return;

    const eventType = typeof frame.t === 'string' ? frame.t : '';
    const eventData = asRecord(frame.d);

    if (eventType === 'READY') {
      readyReceived = true;
      cancelHandshakeTimeout();
      const userObj = asRecord(eventData?.user);
      ctx.logger.info('binding:qq', 'Received op=0 READY from QQ Gateway', {
        sessionId: ctx.sessionId,
        botUser: readNonEmptyString(userObj?.username) ?? undefined,
        qqSessionId: readNonEmptyString(eventData?.session_id) ?? undefined,
      });
      ctx.markListening();
      return;
    }

    if (eventType === 'C2C_MESSAGE_CREATE' && eventData) {
      const content = readNonEmptyString(eventData.content) ?? '';
      const matched = matchBindCommand(content, ctx.code);
      const author = asRecord(eventData.author);
      const targetId = readNonEmptyString(author?.user_openid) ?? readNonEmptyString(author?.id);
      ctx.logger.debug('binding:qq', 'Received C2C_MESSAGE_CREATE event', {
        sessionId: ctx.sessionId,
        matched,
        hasOpenId: Boolean(targetId),
        contentPreview: content.slice(0, BINDING_DEFAULTS.contentPreviewChars),
      });
      if (!matched || !targetId) return;

      const senderName =
        readNonEmptyString(author?.username) ?? readNonEmptyString(author?.union_openid) ?? null;

      ctx.markMatched({
        targetType: 'c2c',
        targetId,
        senderName,
        chatKind: 'private',
        rawEventType: eventType,
        capturedAt: new Date(ctx.now()).toISOString(),
      });
      return;
    }

    if (
      (eventType === 'GROUP_AT_MESSAGE_CREATE' || eventType === 'GROUP_MESSAGE_CREATE') &&
      eventData
    ) {
      const content = readNonEmptyString(eventData.content) ?? '';
      const matched = matchBindCommand(content, ctx.code);
      const targetId = readNonEmptyString(eventData.group_openid);
      ctx.logger.debug('binding:qq', `Received ${eventType} event`, {
        sessionId: ctx.sessionId,
        matched,
        hasGroupOpenId: Boolean(targetId),
        contentPreview: content.slice(0, BINDING_DEFAULTS.contentPreviewChars),
      });
      if (!matched || !targetId) return;

      const author = asRecord(eventData.author);
      const senderName =
        readNonEmptyString(author?.member_nickname) ??
        readNonEmptyString(author?.username) ??
        readNonEmptyString(author?.member_openid) ??
        null;

      ctx.markMatched({
        targetType: 'group',
        targetId,
        senderName,
        chatKind: 'group',
        rawEventType: eventType,
        capturedAt: new Date(ctx.now()).toISOString(),
      });
      return;
    }

    ctx.logger.debug('binding:qq', 'Ignored non-matching QQ Gateway dispatch event', {
      sessionId: ctx.sessionId,
      eventType,
    });
  };

  const onError = (event: unknown): void => {
    if (ctx.isStopped()) return;
    const errMsg =
      event && typeof event === 'object' && 'message' in event && typeof event.message === 'string'
        ? event.message
        : 'QQ Gateway WebSocket encountered a connection error';
    const err = new PushDeliveryError(errMsg, {
      code: 'QQ_WS_NETWORK_ERROR',
      retryable: true,
    });
    ctx.markFailed(err.message, translateProviderError('qq_official', err));
  };

  const onClose = (event: unknown): void => {
    ctx.untrackSocket(ws);
    if (ctx.isStopped()) return;
    const closeCode =
      event && typeof event === 'object' && 'code' in event && typeof event.code === 'number'
        ? event.code
        : undefined;
    const closeReason =
      event && typeof event === 'object' && 'reason' in event && typeof event.reason === 'string'
        ? event.reason.trim()
        : '';
    const err = new PushDeliveryError(
      `QQ Gateway WebSocket closed unexpectedly${closeCode !== undefined ? ` (code ${closeCode})` : ''}${closeReason ? `: ${closeReason}` : ''}`,
      {
        code: closeCode === 4004 || closeCode === 4014 ? 'QQ_WS_INVALID_SESSION' : 'QQ_WS_CLOSED',
        retryable: closeCode !== 4004 && closeCode !== 4014,
      },
    );
    ctx.markFailed(err.message, translateProviderError('qq_official', err));
  };

  const onOpen = (): void => {
    ctx.logger.info('binding:qq', 'QQ Gateway WebSocket connected', {
      sessionId: ctx.sessionId,
      gatewayUrl,
    });
  };

  ws.addEventListener('open', onOpen);
  ws.addEventListener('message', onMessage);
  ws.addEventListener('error', onError);
  ws.addEventListener('close', onClose);

  ctx.registerTeardown(() => {
    cancelHandshakeTimeout();
    ws.removeEventListener('open', onOpen);
    ws.removeEventListener('message', onMessage);
    ws.removeEventListener('error', onError);
    ws.removeEventListener('close', onClose);
    ctx.untrackSocket(ws);
    try {
      if (ws.readyState === 0 || ws.readyState === 1) {
        ws.close(1000, 'binding-session-closed');
      }
    } catch {
      // Ignore close error on already-closed handle.
    }
  });
}
