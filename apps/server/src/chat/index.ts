import { createHealthPayload } from '@mg/shared';
import { Hono } from 'hono';
import { registerAdminBindingRoutes } from './routes/admin-binding';
import { registerAdminChannelRoutes } from './routes/admin-channels';
import { registerAdminOperationRoutes } from './routes/admin-operations';
import { registerAdminProviderRoutes } from './routes/admin-providers';
import type { ChatGatewayRuntime } from './runtime';

/**
 * Route group for the chat module (without `/api` prefix). Mounted natively under `/api/chat`
 * on the single hub admin app so requests skip cloning and forwarding.
 */
export function createChatGatewayRoutes(runtime: ChatGatewayRuntime): Hono {
  const app = new Hono();

  app.get('/health', (c) => c.json(createHealthPayload('chat-gateway')));

  registerAdminProviderRoutes(app, runtime);
  registerAdminBindingRoutes(app, runtime);
  registerAdminChannelRoutes(app, runtime);
  registerAdminOperationRoutes(app, runtime);

  return app;
}

/**
 * Standalone management app exposing chat routes under `/api/*` for focused module tests.
 */
export function createChatGatewayApp(runtime: ChatGatewayRuntime): Hono {
  const app = new Hono();
  app.route('/api', createChatGatewayRoutes(runtime));
  app.all('*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));
  return app;
}

export * from './binding';
export * from './channel-summaries';
export * from './db';
export * from './deliveries';
export * from './destinations';
export * from './diagnostics';
export * from './dispatch';
export * from './providers';
export * from './worker/delivery-worker';
export * from './runtime';
