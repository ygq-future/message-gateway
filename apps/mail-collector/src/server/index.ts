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
import { registerAdminAccountRoutes } from './routes/admin-accounts';
import { registerAdminOperationRoutes } from './routes/admin-operations';
import { registerAdminSettingsRoutes } from './routes/admin-settings';
import { registerInternalRoutes } from './routes/internal';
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
  const requireSession = registerConsoleAuth(app, {
    id: 'mail-collector',
    provider: runtime.secrets,
    getPeer,
    cookieSecure: options?.cookieSecure,
    now: runtime.now,
  });
  registerPeerRoutes(app, requireSession);
  app.use('/api/*', requireSession);

  registerAdminAccountRoutes(app, runtime);
  registerAdminOperationRoutes(app, runtime);
  registerAdminSettingsRoutes(app, runtime);
  registerInternalRoutes(app, runtime);

  app.all('/api/*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));
  app.get('*', (c) => serveSpaAsset(c, distRoot));

  return app;
}

export interface CreateMailCollectorBackendOptions extends CreateMailCollectorRuntimeOptions {
  distRoot?: string;
  cookieSecure?: boolean;
}

export interface MailCollectorBackendHandle {
  readonly runtime: MailCollectorRuntime;
  readonly app: Hono;
  /** Peer-scoped fetch handler for callers that own the console listener (dev middleware). */
  readonly fetch: Hono['fetch'];
  stop(): Promise<void>;
}

/**
 * Builds the runtime, peer scope and Hono app without binding the console port. Used by the dev
 * entry, which dispatches API traffic through the Vite listener on the same port.
 */
export function createMailCollectorBackend(
  options?: CreateMailCollectorBackendOptions,
): MailCollectorBackendHandle {
  const runtime = createMailCollectorRuntime({
    ...options,
    startWorkers: options?.startWorkers ?? true,
  });
  configurePeers({
    id: 'mail-collector',
    dataDir: runtime.secrets.dataDir,
    token: runtime.secrets.internalApiToken,
    currentToken: () => runtime.secrets.internalApiToken,
  });

  const app = createMailCollectorApp(runtime, {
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

export interface StartMailCollectorServerOptions extends CreateMailCollectorBackendOptions {
  host?: string;
  port?: number;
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
  const host = options?.host ?? Bun.env.MAIL_COLLECTOR_HOST ?? DEFAULT_LISTEN_HOST;
  const port = options?.port ?? Number(Bun.env.MAIL_COLLECTOR_PORT ?? DEFAULT_PORTS.mailCollector);
  const backend = createMailCollectorBackend(options);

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
export * from './proxy';
export * from './runtime';
export * from './settings';
