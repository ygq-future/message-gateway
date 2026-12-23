import { createHmac } from 'node:crypto';
import {
  ADMIN_CONSOLE_CSP,
  createCsrfOriginMiddleware,
  createHealthPayload,
  createRequestLoggerMiddleware,
  createSecurityHeadersMiddleware,
  createSessionAuthMiddleware,
  matchesBasePath,
  type MessageDeliveryQuery,
  normalizeBasePath,
  registerAdminAuthRoutes,
  stripBasePath,
} from '@mg/shared';
import { Hono } from 'hono';
import { resolveDistRoot, serveSpaAsset } from './static';
import { createWebhookHookHandler } from './ingress/hooks';
import { registerAdminAiRoutes } from './routes/admin-ai';
import { registerAdminAuditRoutes, historyQuerySchema } from './routes/admin-audits';
export { readHistoryAudits } from './routes/admin-audits';
export { auditStatusForSuppressionReason } from './audit/types';
import { registerAdminDryRunRoutes } from './routes/admin-dry-run';
import { registerAdminGuardRoutes } from './routes/admin-guard';
import { registerAdminNetworkRoutes } from './routes/admin-network';
import { registerAdminOverviewRoutes } from './routes/admin-overview';
import { registerAdminRedactionRoutes } from './routes/admin-redaction';
import { registerAdminRoutingRoutes } from './routes/admin-routing';
import { registerAdminBackupRoutes } from './routes/admin-backup';
import { registerAdminSettingsRoutes } from './routes/admin-settings';
import { registerAdminSourceNotificationRoutes } from './routes/admin-source-notifications';
import { registerAdminSourceRoutes } from './routes/admin-sources';
import { registerAdminSystemOneRoutes } from './routes/admin-systemone';
import { registerAdminEventsRoute } from './events';
import type { WebhookHubRuntime } from './runtime';

function hubSessionSecret(secret: string): string {
  return createHmac('sha256', secret).update('mg/session/webhook-hub/').digest('base64url');
}

/**
 * Public-facing ingress app (:3000): strictly exposes webhook ingress and health probe only.
 * Management APIs, internal APIs and Web UI are never mounted on this server.
 */
export function createWebhookHubPublicApp(
  runtime: WebhookHubRuntime,
  options?: { cookieSecure?: boolean },
): Hono {
  const app = new Hono();

  app.use('*', createSecurityHeadersMiddleware({ hsts: options?.cookieSecure }));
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
  /** Optional URL sub-path prefix under which the console and its APIs are mounted (e.g. `'/console'`). */
  basePath?: string;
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
  const distRoot = options?.distRoot ?? resolveDistRoot('console');
  const basePath = normalizeBasePath(options?.basePath);
  const app = new Hono();

  if (!basePath) {
    app.use(
      '*',
      createSecurityHeadersMiddleware({
        hsts: options?.cookieSecure,
        csp: ADMIN_CONSOLE_CSP,
      }),
    );
    app.use('*', createRequestLoggerMiddleware({ logger: runtime.logger, now: runtime.now }));
  }
  app.get('/api/health', (c) => c.json(createHealthPayload('webhook-hub')));
  app.use('/api/*', createCsrfOriginMiddleware());

  const cookieName = 'mg_session_webhook-hub';
  const secret = () => hubSessionSecret(runtime.secrets.sessionSecret);
  const requireSession = createSessionAuthMiddleware({
    secret,
    cookieName,
    now: runtime.now,
    getSessionEpoch: () => runtime.authSecurity.authStore.getSessionEpoch(),
  });
  registerAdminAuthRoutes(app, {
    provider: runtime.secrets,
    sessionSecret: secret,
    cookieName,
    cookieSecure: options?.cookieSecure,
    cookiePath: basePath || '/',
    now: runtime.now,
    authStore: runtime.authSecurity.authStore,
    twoFactorStore: runtime.authSecurity.twoFactorStore,
    trustedProxies: runtime.trustedProxyIps,
    onBruteForceAlert: (alert) => {
      runtime.logger.warn('auth', 'Admin authentication brute-force threshold triggered', {
        ip: alert.ip,
        failedCount: alert.failedCount,
        lockedSeconds: alert.lockedSeconds,
        globalRecentFailures: alert.globalRecentFailures,
      });
    },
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

  registerAdminEventsRoute(app, runtime.events);
  registerAdminSourceNotificationRoutes(app, runtime);
  registerAdminSourceRoutes(app, runtime);
  registerAdminOverviewRoutes(app, runtime);
  registerAdminRedactionRoutes(app, runtime);
  registerAdminAiRoutes(app, runtime);
  registerAdminRoutingRoutes(app, runtime);
  registerAdminAuditRoutes(app, runtime);
  registerAdminDryRunRoutes(app, runtime);
  registerAdminGuardRoutes(app, runtime);
  registerAdminSystemOneRoutes(app, runtime);
  registerAdminSettingsRoutes(app, runtime, options?.onProxyChanged);
  registerAdminBackupRoutes(app, runtime, options?.onProxyChanged);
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
  app.get('*', (c) => serveSpaAsset(c, distRoot, { basePath }));

  if (!basePath) return app;

  const rootApp = new Hono();
  rootApp.use(
    '*',
    createSecurityHeadersMiddleware({
      hsts: options?.cookieSecure,
      csp: ADMIN_CONSOLE_CSP,
    }),
  );
  rootApp.use('*', createRequestLoggerMiddleware({ logger: runtime.logger, now: runtime.now }));
  rootApp.get('/', (c) => c.redirect(`${basePath}/`, 302));
  rootApp.all('*', (c) => {
    const url = new URL(c.req.url);
    if (!matchesBasePath(url.pathname, basePath)) {
      return c.json({ ok: false, error: 'Not Found' }, 404);
    }
    url.pathname = stripBasePath(url.pathname, basePath);
    return app.fetch(new Request(url, c.req.raw));
  });

  return rootApp;
}

export type { InternalMailIngestInput, InternalMailIngestResult } from './ingress/internal-mail';
export {
  DATABASE_MIGRATIONS_TABLE,
  WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
  openWebhookHubDatabase,
  systemSettings as webhookHubSystemSettings,
} from './db';
export {
  GUARD_SETTINGS_SETTING_KEY,
  OUTBOUND_PROXY_SETTING_KEY,
  setGuardSettings,
} from './settings';
export * from './runtime';
