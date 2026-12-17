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
import { createWebhookHookHandler } from './ingress/hooks';
import { registerAdminAiRoutes } from './routes/admin-ai';
import { registerAdminAuditRoutes } from './routes/admin-audits';
import { registerAdminDestinationRoutes } from './routes/admin-destinations';
import { registerAdminDiscoveryRoutes } from './routes/admin-discovery';
import { registerAdminDryRunRoutes } from './routes/admin-dry-run';
import { registerAdminGuardRoutes } from './routes/admin-guard';
import { registerAdminNetworkRoutes } from './routes/admin-network';
import { registerAdminOverviewRoutes } from './routes/admin-overview';
import { registerAdminRedactionRoutes } from './routes/admin-redaction';
import { registerAdminRoutingRoutes } from './routes/admin-routing';
import { registerAdminSettingsRoutes } from './routes/admin-settings';
import { registerAdminSourceNotificationRoutes } from './routes/admin-source-notifications';
import { registerAdminSourceRoutes } from './routes/admin-sources';
import { registerInternalRoutes } from './routes/internal';
import type { IngressBindTarget } from './network';
import {
  createWebhookHubRuntime,
  type CreateWebhookHubRuntimeOptions,
  type WebhookHubRuntime,
} from './runtime';

/**
 * Public-facing ingress app (:3000): strictly exposes webhook ingress and health probe only.
 * Management APIs, internal APIs and Web UI are never mounted on this server.
 */
export function createWebhookHubPublicApp(runtime: WebhookHubRuntime): Hono {
  const app = new Hono();

  app.use('*', createRequestLoggerMiddleware({ logger: runtime.logger, now: runtime.now }));
  app.get('/health', (c) => c.json(createHealthPayload('webhook-hub-public')));
  app.all('/hooks/:sourceKey', createWebhookHookHandler(runtime));

  return app;
}

export interface CreateWebhookHubAdminAppOptions {
  distRoot?: string;
  cookieSecure?: boolean;
}

/**
 * Internal management & service-to-service app (:3001): hosts admin API, internal API, and Web UI.
 */
export function createWebhookHubAdminApp(
  runtime: WebhookHubRuntime,
  options?: CreateWebhookHubAdminAppOptions,
): Hono {
  const distRoot = options?.distRoot ?? resolveDistRoot('webhook-hub');
  const app = new Hono();

  app.use('*', createRequestLoggerMiddleware({ logger: runtime.logger, now: runtime.now }));
  app.get('/api/health', (c) => c.json(createHealthPayload('webhook-hub')));

  const requireSession = registerConsoleAuth(app, {
    id: 'webhook-hub',
    provider: runtime.secrets,
    getPeer,
    cookieSecure: options?.cookieSecure,
    now: runtime.now,
  });
  registerPeerRoutes(app, requireSession);
  app.use('/api/*', requireSession);

  registerAdminSourceNotificationRoutes(app, runtime);
  registerAdminSourceRoutes(app, runtime);
  registerAdminDiscoveryRoutes(app, runtime);
  registerAdminOverviewRoutes(app, runtime);
  registerAdminRedactionRoutes(app, runtime);
  registerAdminAiRoutes(app, runtime);
  registerAdminRoutingRoutes(app, runtime);
  registerAdminDestinationRoutes(app, runtime);
  registerAdminAuditRoutes(app, runtime);
  registerAdminDryRunRoutes(app, runtime);
  registerAdminGuardRoutes(app, runtime);
  registerAdminSettingsRoutes(app, runtime);
  registerAdminNetworkRoutes(app, runtime);
  registerInternalRoutes(app, runtime);

  app.all('/api/*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));
  app.all('/internal/*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));
  app.get('*', (c) => serveSpaAsset(c, distRoot));

  return app;
}

export interface StartWebhookHubServersOptions extends CreateWebhookHubRuntimeOptions {
  publicHost?: string;
  publicPort?: number;
  adminHost?: string;
  adminPort?: number;
  distRoot?: string;
  cookieSecure?: boolean;
}

interface WebhookHubLauncherHandle {
  readonly runtime: WebhookHubRuntime;
  readonly adminApp: Hono;
  readonly adminFetch: Hono['fetch'];
  readonly publicServer: Bun.Server<undefined>;
  readonly adminServer?: Bun.Server<undefined>;
  stop(): Promise<void>;
}

/**
 * Binds the public ingress listener and, when requested, the admin/internal listener. The dev
 * entry skips the admin listener because Vite serves :3001 in the same process.
 */
function launchWebhookHubServers(
  options: StartWebhookHubServersOptions | undefined,
  bindAdmin: boolean,
): WebhookHubLauncherHandle {
  const publicHost = options?.publicHost ?? Bun.env.WEBHOOK_HUB_PUBLIC_HOST ?? DEFAULT_LISTEN_HOST;
  const publicPort =
    options?.publicPort ??
    Number(Bun.env.WEBHOOK_HUB_PUBLIC_PORT ?? DEFAULT_PORTS.webhookHubPublic);
  const adminHost = options?.adminHost ?? Bun.env.WEBHOOK_HUB_ADMIN_HOST ?? DEFAULT_LISTEN_HOST;
  const adminPort =
    options?.adminPort ?? Number(Bun.env.WEBHOOK_HUB_ADMIN_PORT ?? DEFAULT_PORTS.webhookHubAdmin);

  let publicServer: Bun.Server<undefined> | undefined;
  let adminServer: Bun.Server<undefined> | undefined;
  const runtime = createWebhookHubRuntime({
    ...options,
    defaultPublicBind: { host: publicHost, port: publicPort },
    applyIngressBind: rebindPublicListener,
    adminPort,
  });
  configurePeers({
    id: 'webhook-hub',
    dataDir: runtime.secrets.dataDir,
    token: runtime.secrets.internalApiToken,
    currentToken: () => runtime.secrets.internalApiToken,
  });
  const publicApp = createWebhookHubPublicApp(runtime);
  const adminApp = createWebhookHubAdminApp(runtime, {
    distRoot: options?.distRoot,
    cookieSecure: options?.cookieSecure,
  });
  const adminFetch = bindPeerScope(adminApp.fetch);

  const publicFetch = bindPeerScope((request: Request) => publicApp.fetch(request));

  /**
   * Rebind only the isolated public ingress listener. Admin/internal stay on their own server and
   * never depend on operator network settings.
   */
  async function rebindPublicListener(target: IngressBindTarget): Promise<void> {
    const previous = publicServer
      ? { hostname: publicServer.hostname, port: publicServer.port }
      : { hostname: publicHost, port: publicPort };
    if (publicServer) await publicServer.stop(true);
    try {
      publicServer = Bun.serve({
        hostname: target.host,
        port: target.port,
        fetch: publicFetch,
      });
    } catch (err) {
      try {
        publicServer = Bun.serve({ ...previous, fetch: publicFetch });
      } catch (rollbackError) {
        publicServer = undefined;
        throw new AggregateError(
          [err, rollbackError],
          'Failed to bind ingress and restore previous listener',
          { cause: rollbackError },
        );
      }
      throw err;
    }
  }

  const startupBind = runtime.network.startupBind();
  try {
    publicServer = Bun.serve({
      hostname: startupBind.host,
      port: startupBind.port,
      fetch: publicFetch,
    });
    runtime.network.markApplied(startupBind);
    if (bindAdmin) {
      adminServer = Bun.serve({
        hostname: adminHost,
        port: adminPort,
        idleTimeout: 30,
        fetch: adminFetch,
      });
    }
  } catch (err) {
    runtime.logger.error('server', 'Failed to start listeners', {
      publicHost,
      publicPort,
      adminHost,
      adminPort,
      error: err,
    });
    runtime.logger.flush();
    if (publicServer) void publicServer.stop(true);
    if (adminServer) void adminServer.stop(true);
    runtime.close();
    throw err;
  }

  const boundPublic = publicServer;
  if (!boundPublic || (bindAdmin && !adminServer)) {
    if (boundPublic) void boundPublic.stop(true);
    if (adminServer) void adminServer.stop(true);
    runtime.close();
    throw new Error('Failed to start webhook-hub servers');
  }

  async function stop(): Promise<void> {
    const servers = [publicServer, adminServer].filter(
      (server): server is Bun.Server<undefined> => server !== undefined,
    );
    publicServer = undefined;
    adminServer = undefined;
    await Promise.all(servers.map((server) => server.stop(true)));
    // Drain in-flight mail-queue work before the runtime closes its database handle.
    await runtime.mailQueue.stop();
    runtime.close();
  }

  return { runtime, adminApp, adminFetch, publicServer: boundPublic, adminServer, stop };
}

export function startWebhookHubServers(options?: StartWebhookHubServersOptions) {
  const handle = launchWebhookHubServers(options, true);
  const adminServer = handle.adminServer;
  if (!adminServer) {
    void handle.stop();
    throw new Error('Webhook Hub admin listener unavailable');
  }

  return {
    get publicServer() {
      return handle.publicServer;
    },
    adminServer,
    runtime: handle.runtime,
  };
}

export interface WebhookHubDevBackendHandle {
  readonly runtime: WebhookHubRuntime;
  readonly adminApp: Hono;
  readonly publicServer: Bun.Server<undefined>;
  /** Peer-scoped admin/internal fetch for mounting on the shared dev Vite listener. */
  readonly fetch: Hono['fetch'];
  stop(): Promise<void>;
}

/**
 * Dev listener set: public :3000 stays a real Bun listener (LAN rebind preserved), while
 * admin/internal/Web UI are dispatched by the dev entry on the console's Vite port.
 */
export function startWebhookHubDevBackend(
  options?: StartWebhookHubServersOptions,
): WebhookHubDevBackendHandle {
  const handle = launchWebhookHubServers(options, false);
  return {
    runtime: handle.runtime,
    adminApp: handle.adminApp,
    publicServer: handle.publicServer,
    fetch: (request: Request) => handle.adminFetch(request),
    stop: () => handle.stop(),
  };
}

if (import.meta.main) {
  const { publicServer, adminServer, runtime } = startWebhookHubServers();
  runtime.logger.info(
    'server',
    `Listening on public=http://${publicServer.hostname}:${publicServer.port} admin=http://${adminServer.hostname}:${adminServer.port}`,
    { logLevel: runtime.logger.level },
  );
}
