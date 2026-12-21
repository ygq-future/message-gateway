import { createHealthPayload } from '@mg/shared';
import { Hono } from 'hono';
import { registerAdminBindingRoutes } from './routes/admin-binding';
import { registerAdminChannelRoutes } from './routes/admin-channels';
import { registerAdminOperationRoutes } from './routes/admin-operations';
import { registerAdminProviderRoutes } from './routes/admin-providers';
import type { ChatGatewayRuntime } from './runtime';

/**
 * Management routes for the chat module. Authentication and request logging are owned by the
 * single hub admin app, which mounts this app under `/api/chat` (or tests call it directly).
 */
export function createChatGatewayApp(runtime: ChatGatewayRuntime): Hono {
  const app = new Hono();

  app.get('/api/health', (c) => c.json(createHealthPayload('chat-gateway')));

  registerAdminProviderRoutes(app, runtime);
  registerAdminBindingRoutes(app, runtime);
  registerAdminChannelRoutes(app, runtime);
  registerAdminOperationRoutes(app, runtime);

  app.all('*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));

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
