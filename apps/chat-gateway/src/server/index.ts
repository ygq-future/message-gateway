import {
  createHealthPayload,
  createRequestLoggerMiddleware,
  createSessionAuthMiddleware,
  registerAdminAuthRoutes,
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
  registerAdminAuthRoutes(app, {
    provider: runtime.secrets,
    basePath: '/api/auth',
    cookieSecure: options?.cookieSecure ?? false,
    now: runtime.now,
  });

  const requireSession = createSessionAuthMiddleware({
    secret: () => runtime.secrets.sessionSecret,
    now: runtime.now,
  });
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

export interface StartChatGatewayServerOptions extends CreateChatGatewayRuntimeOptions {
  host?: string;
  port?: number;
  distRoot?: string;
  cookieSecure?: boolean;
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
  const host = options?.host ?? Bun.env.CHAT_GATEWAY_HOST ?? '127.0.0.1';
  const port = options?.port ?? Number(Bun.env.CHAT_GATEWAY_PORT ?? 3200);
  const runtime = createChatGatewayRuntime({
    ...options,
    startWorker: options?.startWorker ?? true,
  });

  const app = createChatGatewayApp(runtime, {
    distRoot: options?.distRoot,
    cookieSecure: options?.cookieSecure,
  });

  let server: Bun.Server<undefined>;
  try {
    server = Bun.serve({
      hostname: host,
      port,
      fetch: app.fetch,
    });
  } catch (err) {
    void runtime.close();
    throw err;
  }

  return {
    hostname: server.hostname ?? host,
    port: server.port ?? port,
    runtime,
    app,
    async stop(): Promise<void> {
      await server.stop(true);
      await runtime.close();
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
