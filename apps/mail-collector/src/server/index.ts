import {
  createHealthPayload,
  createRequestLoggerMiddleware,
  createSessionAuthMiddleware,
  registerAdminAuthRoutes,
  resolveDistRoot,
  serveSpaAsset,
} from '@mg/shared';
import { Hono } from 'hono';
import { registerAdminAccountRoutes } from './routes/admin-accounts';
import { registerAdminOperationRoutes } from './routes/admin-operations';
import { registerAdminSettingsRoutes } from './routes/admin-settings';
import {
  createMailCollectorRuntime,
  type CreateMailCollectorRuntimeOptions,
  type MailCollectorRuntime,
} from './runtime';

export interface CreateMailCollectorAppOptions {
  distRoot?: string;
  cookieSecure?: boolean;
}

export function createMailCollectorApp(
  runtime: MailCollectorRuntime,
  options?: CreateMailCollectorAppOptions,
): Hono {
  const distRoot = options?.distRoot ?? resolveDistRoot('mail-collector');
  const app = new Hono();

  app.use('*', createRequestLoggerMiddleware({ logger: runtime.logger, now: runtime.now }));
  app.get('/api/health', (c) => c.json(createHealthPayload('mail-collector')));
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

  registerAdminAccountRoutes(app, runtime);
  registerAdminOperationRoutes(app, runtime);
  registerAdminSettingsRoutes(app, runtime);

  app.all('/api/*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));
  app.get('*', (c) => serveSpaAsset(c, distRoot));

  return app;
}

export interface StartMailCollectorServerOptions extends CreateMailCollectorRuntimeOptions {
  host?: string;
  port?: number;
  distRoot?: string;
  cookieSecure?: boolean;
}

export interface MailCollectorServerHandle {
  readonly hostname: string;
  readonly port: number;
  readonly runtime: MailCollectorRuntime;
  readonly app: Hono;
  stop(): Promise<void>;
}

export function startMailCollectorServer(
  options?: StartMailCollectorServerOptions,
): MailCollectorServerHandle {
  const host = options?.host ?? Bun.env.MAIL_COLLECTOR_HOST ?? '127.0.0.1';
  const port = options?.port ?? Number(Bun.env.MAIL_COLLECTOR_PORT ?? 3100);
  const runtime = createMailCollectorRuntime({
    ...options,
    startWorkers: options?.startWorkers ?? true,
  });

  const app = createMailCollectorApp(runtime, {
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
  const handle = startMailCollectorServer();
  handle.runtime.logger.info('server', `Listening on http://${handle.hostname}:${handle.port}`, {
    mode: handle.runtime.secrets.mode,
    dataDir: handle.runtime.secrets.dataDir,
  });
}

export * from './accounts';
export * from './db';
export * from './imap/client';
export * from './imap/parser';
export * from './imap/poller';
export * from './imap/probe';
export * from './imap/types';
export * from './outbox/worker';
export * from './presets';
export * from './runtime';
export * from './settings';
