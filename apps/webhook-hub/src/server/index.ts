import { createHmac } from 'node:crypto';
import {
  createHealthPayload,
  createRequestLoggerMiddleware,
  createSessionAuthMiddleware,
  type MessageDeliveryQuery,
  registerAdminAuthRoutes,
  resolveDistRoot,
  serveSpaAsset,
} from '@mg/shared';
import { Hono } from 'hono';
import { createWebhookHookHandler } from './ingress/hooks';
import { registerAdminAiRoutes } from './routes/admin-ai';
import { registerAdminAuditRoutes, historyQuerySchema } from './routes/admin-audits';
export { readHistoryAudits } from './routes/admin-audits';
export { auditStatusForSuppressionReason } from './audit/types';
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
import type { WebhookHubRuntime } from './runtime';

function hubSessionSecret(secret: string): string {
  return createHmac('sha256', secret).update('mg/session/webhook-hub/').digest('base64url');
}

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

export interface MountedModuleApp {
  /** URL prefix on the admin app, e.g. `/api/mail`. */
  prefix: string;
  /** Module admin app whose routes live under `/api/...`. */
  app: Hono;
}

export interface CreateWebhookHubAdminAppOptions {
  listMessageDeliveries?: (query: MessageDeliveryQuery) => Promise<Response>;
  onProxyChanged?: () => void;
  distRoot?: string;
  cookieSecure?: boolean;
  /** Module admin apps mounted in-process under their own prefixes behind the single hub login. */
  moduleApps?: readonly MountedModuleApp[];
}

/**
 * Single management app (:3001): hosts the hub admin API, the single admin login, the mounted
 * mail/chat module management routes, and the unified Web UI. Internal service routes are never
 * mounted here.
 */
export function createWebhookHubAdminApp(
  runtime: WebhookHubRuntime,
  options?: CreateWebhookHubAdminAppOptions,
): Hono {
  const distRoot = options?.distRoot ?? resolveDistRoot('webhook-hub');
  const app = new Hono();

  app.use('*', createRequestLoggerMiddleware({ logger: runtime.logger, now: runtime.now }));
  app.get('/api/health', (c) => c.json(createHealthPayload('webhook-hub')));

  const cookieName = 'mg_session_webhook-hub';
  const secret = () => hubSessionSecret(runtime.secrets.sessionSecret);
  const requireSession = createSessionAuthMiddleware({
    secret,
    cookieName,
    now: runtime.now,
  });
  registerAdminAuthRoutes(app, {
    provider: runtime.secrets,
    sessionSecret: secret,
    cookieName,
    cookieSecure: options?.cookieSecure,
    now: runtime.now,
  });
  app.use('/api/*', requireSession);

  const listDeliveries = options?.listMessageDeliveries;
  if (listDeliveries) {
    app.get('/api/message-deliveries', async (c) => {
      const query = historyQuerySchema.safeParse(c.req.query());
      if (!query.success)
        return c.json({ ok: false, error: 'Invalid message delivery query' }, 400);
      return listDeliveries(query.data);
    });
  }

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
  registerAdminSettingsRoutes(app, runtime, options?.onProxyChanged);
  registerAdminNetworkRoutes(app, runtime);

  for (const mounted of options?.moduleApps ?? []) {
    const prefix = mounted.prefix.replace(/\/+$/, '');
    app.all(`${prefix}/*`, (c) => {
      const url = new URL(c.req.url);
      const stripped = url.pathname.slice(prefix.length) || '/';
      url.pathname = `/api${stripped}`;
      return mounted.app.fetch(new Request(url, c.req.raw));
    });
  }

  app.all('/api/*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));
  app.all('/internal/*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));
  app.get('*', (c) => serveSpaAsset(c, distRoot));

  return app;
}

export type {
  ChatGatewayPort,
  ChannelsSyncResult,
  GatewayDestinationsResult,
} from './gateway/client';
export type { MailboxDiscovery, MailSourcePort } from './sources/internal';
export type { MailCallbackOutcome, MailCallbackPort } from './mail-queue/callback';
export type { InternalMailIngestInput, InternalMailIngestResult } from './ingress/internal-mail';
export * from './runtime';
