import {
  createHealthPayload,
  createRequestLoggerMiddleware,
  createServiceLogger,
  resolveDistRoot,
  serveSpaAsset,
} from '@mg/shared';
import { Hono } from 'hono';

/**
 * Public-facing ingress app (:3000): strictly exposes webhook ingress and health probe only.
 * Management APIs and Web UI are never mounted on this server.
 */
export function createWebhookHubPublicApp(): Hono {
  const app = new Hono();
  const logger = createServiceLogger({ service: 'webhook-hub:public' });

  app.use('*', createRequestLoggerMiddleware({ logger }));
  app.get('/health', (c) => c.json(createHealthPayload('webhook-hub-public')));

  return app;
}

/**
 * Internal management & service-to-service app (:3001): hosts admin API, internal API, and Web UI.
 */
export function createWebhookHubAdminApp(distRoot = resolveDistRoot('webhook-hub')): Hono {
  const app = new Hono();
  const logger = createServiceLogger({ service: 'webhook-hub:admin' });

  app.use('*', createRequestLoggerMiddleware({ logger }));
  app.get('/api/health', (c) => c.json(createHealthPayload('webhook-hub')));
  app.get('*', (c) => serveSpaAsset(c, distRoot));

  return app;
}

export function startWebhookHubServers(options?: {
  publicHost?: string;
  publicPort?: number;
  adminHost?: string;
  adminPort?: number;
}) {
  const publicHost = options?.publicHost ?? Bun.env.WEBHOOK_HUB_PUBLIC_HOST ?? '127.0.0.1';
  const publicPort = options?.publicPort ?? Number(Bun.env.WEBHOOK_HUB_PUBLIC_PORT ?? 3000);
  const adminHost = options?.adminHost ?? Bun.env.WEBHOOK_HUB_ADMIN_HOST ?? '127.0.0.1';
  const adminPort = options?.adminPort ?? Number(Bun.env.WEBHOOK_HUB_ADMIN_PORT ?? 3001);

  const publicServer = Bun.serve({
    hostname: publicHost,
    port: publicPort,
    fetch: createWebhookHubPublicApp().fetch,
  });
  const adminServer = Bun.serve({
    hostname: adminHost,
    port: adminPort,
    fetch: createWebhookHubAdminApp().fetch,
  });

  return { publicServer, adminServer };
}

if (import.meta.main) {
  const { publicServer, adminServer } = startWebhookHubServers();
  const logger = createServiceLogger({ service: 'webhook-hub' });
  logger.info(
    'server',
    `Listening on public=http://${publicServer.hostname}:${publicServer.port} admin=http://${adminServer.hostname}:${adminServer.port}`,
    { logLevel: logger.level },
  );
}
