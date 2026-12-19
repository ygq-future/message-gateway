import {
  createHealthPayload,
  createRequestLoggerMiddleware,
  resolveDistRoot,
  serveSpaAsset,
} from '@mg/shared';
import { Hono } from 'hono';
import { registerAdminBindingRoutes } from './routes/admin-binding';
import { registerAdminChannelRoutes } from './routes/admin-channels';
import { registerAdminOperationRoutes } from './routes/admin-operations';
import { registerAdminProviderRoutes } from './routes/admin-providers';
import type { ChatGatewayRuntime } from './runtime';

export interface CreateChatGatewayAppOptions {
  distRoot?: string;
}

/**
 * Management routes for the chat module. Authentication is owned by the single hub admin app,
 * which mounts this app under its module prefix (or tests call it directly).
 */
export function createChatGatewayApp(
  runtime: ChatGatewayRuntime,
  options?: CreateChatGatewayAppOptions,
): Hono {
  const distRoot = options?.distRoot ?? resolveDistRoot('chat-gateway');
  const app = new Hono();

  app.use('*', createRequestLoggerMiddleware({ logger: runtime.logger, now: runtime.now }));
  app.get('/api/health', (c) => c.json(createHealthPayload('chat-gateway')));

  registerAdminProviderRoutes(app, runtime);
  registerAdminBindingRoutes(app, runtime);
  registerAdminChannelRoutes(app, runtime);
  registerAdminOperationRoutes(app, runtime);

  app.all('/api/*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));
  app.all('/internal/*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));
  app.get('*', (c) => serveSpaAsset(c, distRoot));

  return app;
}

export * from './binding';
export * from './db';
export * from './destinations';
export * from './diagnostics';
export * from './dispatch';
export * from './providers';
export * from './worker/delivery-worker';
export { readDeliveryJobs } from './routes/admin-operations';
export * from './runtime';
