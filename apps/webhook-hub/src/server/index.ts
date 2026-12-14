import {
  createHealthPayload,
  createRequestLoggerMiddleware,
  createSessionAuthMiddleware,
  registerAdminAuthRoutes,
  resolveDistRoot,
  serveSpaAsset,
} from '@mg/shared';
import { Hono } from 'hono';
import { createWebhookHookHandler } from './ingress/hooks';
import { registerAdminAiRoutes } from './routes/admin-ai';
import { registerAdminAuditRoutes } from './routes/admin-audits';
import { registerAdminDryRunRoutes } from './routes/admin-dry-run';
import { registerAdminGuardRoutes } from './routes/admin-guard';
import { registerAdminOverviewRoutes } from './routes/admin-overview';
import { registerAdminRedactionRoutes } from './routes/admin-redaction';
import { registerAdminRoutingRoutes } from './routes/admin-routing';
import { registerAdminSettingsRoutes } from './routes/admin-settings';
import { registerAdminSourceRoutes } from './routes/admin-sources';
import { registerInternalRoutes } from './routes/internal';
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

  registerAdminSourceRoutes(app, runtime);
  registerAdminOverviewRoutes(app, runtime);
  registerAdminRedactionRoutes(app, runtime);
  registerAdminAiRoutes(app, runtime);
  registerAdminRoutingRoutes(app, runtime);
  registerAdminAuditRoutes(app, runtime);
  registerAdminDryRunRoutes(app, runtime);
  registerAdminGuardRoutes(app, runtime);
  registerAdminSettingsRoutes(app, runtime);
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

export function startWebhookHubServers(options?: StartWebhookHubServersOptions) {
  const publicHost = options?.publicHost ?? Bun.env.WEBHOOK_HUB_PUBLIC_HOST ?? '127.0.0.1';
  const publicPort = options?.publicPort ?? Number(Bun.env.WEBHOOK_HUB_PUBLIC_PORT ?? 3000);
  const adminHost = options?.adminHost ?? Bun.env.WEBHOOK_HUB_ADMIN_HOST ?? '127.0.0.1';
  const adminPort = options?.adminPort ?? Number(Bun.env.WEBHOOK_HUB_ADMIN_PORT ?? 3001);

  const runtime = createWebhookHubRuntime(options);
  const publicApp = createWebhookHubPublicApp(runtime);
  const adminApp = createWebhookHubAdminApp(runtime, {
    distRoot: options?.distRoot,
    cookieSecure: options?.cookieSecure,
  });

  let publicServer: Bun.Server<undefined> | undefined;
  let adminServer: Bun.Server<undefined> | undefined;
  try {
    publicServer = Bun.serve({
      hostname: publicHost,
      port: publicPort,
      fetch: publicApp.fetch,
    });
    adminServer = Bun.serve({
      hostname: adminHost,
      port: adminPort,
      fetch: adminApp.fetch,
    });
  } catch (err) {
    if (publicServer) {
      void publicServer.stop(true);
    }
    runtime.close();
    throw err;
  }

  if (!publicServer || !adminServer) {
    runtime.close();
    throw new Error('Failed to start webhook-hub servers');
  }

  return { publicServer, adminServer, runtime };
}

if (import.meta.main) {
  const { publicServer, adminServer, runtime } = startWebhookHubServers();
  runtime.logger.info(
    'server',
    `Listening on public=http://${publicServer.hostname}:${publicServer.port} admin=http://${adminServer.hostname}:${adminServer.port}`,
    { logLevel: runtime.logger.level },
  );
}
