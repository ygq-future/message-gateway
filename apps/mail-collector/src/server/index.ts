import {
  createHealthPayload,
  createRequestLoggerMiddleware,
  createServiceLogger,
  resolveDistRoot,
  serveSpaAsset,
} from '@mg/shared';
import { Hono } from 'hono';

export function createMailCollectorApp(distRoot = resolveDistRoot('mail-collector')): Hono {
  const app = new Hono();
  const logger = createServiceLogger({ service: 'mail-collector' });

  app.use('*', createRequestLoggerMiddleware({ logger }));
  app.get('/api/health', (c) => c.json(createHealthPayload('mail-collector')));
  app.get('*', (c) => serveSpaAsset(c, distRoot));

  return app;
}

export function startMailCollectorServer(options?: { host?: string; port?: number }) {
  const host = options?.host ?? Bun.env.MAIL_COLLECTOR_HOST ?? '127.0.0.1';
  const port = options?.port ?? Number(Bun.env.MAIL_COLLECTOR_PORT ?? 3100);
  const app = createMailCollectorApp();
  return Bun.serve({
    hostname: host,
    port,
    fetch: app.fetch,
  });
}

if (import.meta.main) {
  const server = startMailCollectorServer();
  const logger = createServiceLogger({ service: 'mail-collector' });
  logger.info('server', `Listening on http://${server.hostname}:${server.port}`, {
    logLevel: logger.level,
  });
}
