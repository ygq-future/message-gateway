import { createHealthPayload, resolveDistRoot, serveSpaAsset } from '@mg/shared';
import { Hono } from 'hono';

export function createChatGatewayApp(distRoot = resolveDistRoot('chat-gateway')): Hono {
  const app = new Hono();

  app.get('/api/health', (c) => c.json(createHealthPayload('chat-gateway')));
  app.get('*', (c) => serveSpaAsset(c, distRoot));

  return app;
}

export function startChatGatewayServer(options?: { host?: string; port?: number }) {
  const host = options?.host ?? Bun.env.CHAT_GATEWAY_HOST ?? '127.0.0.1';
  const port = options?.port ?? Number(Bun.env.CHAT_GATEWAY_PORT ?? 3200);
  const app = createChatGatewayApp();
  return Bun.serve({
    hostname: host,
    port,
    fetch: app.fetch,
  });
}

if (import.meta.main) {
  const server = startChatGatewayServer();
  console.log(`[chat-gateway] listening on http://${server.hostname}:${server.port}`);
}
