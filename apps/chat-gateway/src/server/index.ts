import { DEFAULT_LISTEN_HOST, DEFAULT_PORTS } from '@mg/shared/defaults';
import {
  bindPeerScope,
  createHealthPayload,
  createRequestLoggerMiddleware,
  configurePeers,
  getPeer,
  registerConsoleAuth,
  registerPeerRoutes,
  resolveDistRoot,
  serveSpaAsset,
} from '@mg/shared';
import { Hono } from 'hono';
import { registerAdminBindingRoutes } from './routes/admin-binding';
import { registerAdminChannelRoutes } from './routes/admin-channels';
import { registerAdminOperationRoutes } from './routes/admin-operations';
import { registerAdminProviderRoutes } from './routes/admin-providers';
import { registerInternalRoutes } from './routes/internal';
import {
  createChatGatewayRuntime,
  type ChatGatewayRuntime,
  type CreateChatGatewayRuntimeOptions,
} from './runtime';

export interface CreateChatGatewayAppOptions {
  distRoot?: string;
  cookieSecure?: boolean;
}

export function createChatGatewayApp(
  runtime: ChatGatewayRuntime,
  options?: CreateChatGatewayAppOptions,
): Hono {
  const distRoot = options?.distRoot ?? resolveDistRoot('chat-gateway');
  const app = new Hono();

  app.use('*', createRequestLoggerMiddleware({ logger: runtime.logger, now: runtime.now }));
  app.get('/api/health', (c) => c.json(createHealthPayload('chat-gateway')));
  const requireSession = registerConsoleAuth(app, {
    id: 'chat-gateway',
    provider: runtime.secrets,
    getPeer,
    cookieSecure: options?.cookieSecure,
    now: runtime.now,
  });
  registerPeerRoutes(app, requireSession);
  app.use('/api/*', requireSession);

  registerAdminProviderRoutes(app, runtime);
  registerAdminBindingRoutes(app, runtime);
  registerAdminChannelRoutes(app, runtime);
  registerAdminOperationRoutes(app, runtime);
  registerInternalRoutes(app, runtime);

  app.all('/api/*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));
  app.all('/internal/*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));

  app.get('*', (c) => serveSpaAsset(c, distRoot));

  return app;
}

export interface CreateChatGatewayBackendOptions extends CreateChatGatewayRuntimeOptions {
  distRoot?: string;
  cookieSecure?: boolean;
}

export interface ChatGatewayBackendHandle {
  readonly runtime: ChatGatewayRuntime;
  readonly app: Hono;
  /** Peer-scoped fetch handler for callers that own the console listener (dev middleware). */
  readonly fetch: Hono['fetch'];
  stop(): Promise<void>;
}

/**
 * Builds the runtime, peer scope and Hono app without binding the console port. Used by the dev
 * entry, which dispatches API traffic through the Vite listener on the same port.
 */
export function createChatGatewayBackend(
  options?: CreateChatGatewayBackendOptions,
): ChatGatewayBackendHandle {
  const runtime = createChatGatewayRuntime({
    ...options,
    startWorker: options?.startWorker ?? true,
  });
  configurePeers({
    id: 'chat-gateway',
    dataDir: runtime.secrets.dataDir,
    token: runtime.secrets.internalApiToken,
    currentToken: () => runtime.secrets.internalApiToken,
  });

  const app = createChatGatewayApp(runtime, {
    distRoot: options?.distRoot,
    cookieSecure: options?.cookieSecure,
  });

  return {
    runtime,
    app,
    fetch: bindPeerScope(app.fetch),
    async stop(): Promise<void> {
      await runtime.close();
    },
  };
}

export interface StartChatGatewayServerOptions extends CreateChatGatewayBackendOptions {
  host?: string;
  port?: number;
}

export interface ChatGatewayServerHandle {
  readonly hostname: string;
  readonly port: number;
  readonly runtime: ChatGatewayRuntime;
  readonly app: Hono;
  stop(): Promise<void>;
}

export function startChatGatewayServer(
  options?: StartChatGatewayServerOptions,
): ChatGatewayServerHandle {
  const host = options?.host ?? Bun.env.CHAT_GATEWAY_HOST ?? DEFAULT_LISTEN_HOST;
  const port = options?.port ?? Number(Bun.env.CHAT_GATEWAY_PORT ?? DEFAULT_PORTS.chatGateway);
  const backend = createChatGatewayBackend(options);

  let server: Bun.Server<undefined>;
  try {
    server = Bun.serve({
      hostname: host,
      port,
      fetch: backend.fetch,
    });
  } catch (err) {
    backend.runtime.logger.error('server', 'Failed to bind listener', { host, port, error: err });
    backend.runtime.logger.flush();
    void backend.stop();
    throw err;
  }

  return {
    hostname: server.hostname ?? host,
    port: server.port ?? port,
    runtime: backend.runtime,
    app: backend.app,
    async stop(): Promise<void> {
      await server.stop(true);
      await backend.stop();
    },
  };
}

if (import.meta.main) {
  const handle = startChatGatewayServer();
  handle.runtime.logger.info('server', `Listening on http://${handle.hostname}:${handle.port}`, {
    mode: handle.runtime.secrets.mode,
    dataDir: handle.runtime.secrets.dataDir,
    logLevel: handle.runtime.logger.level,
  });

  const shutdown = () => {
    handle.runtime.logger.info('server', 'Received shutdown signal, draining connections');
    void handle.stop().finally(() => {
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

export * from './binding';
export * from './db';
export * from './diagnostics';
export * from './providers';
export * from './worker/delivery-worker';
export * from './runtime';
