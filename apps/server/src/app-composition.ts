import path from 'node:path';
import {
  attachRequestRemoteIp,
  createServiceLogger,
  loadRuntimeSecrets,
  normalizeBasePath,
  type RuntimePathOptions,
  type RuntimeSecrets,
} from '@mg/shared';
import { DEFAULT_LISTEN_HOST, DEFAULT_PORTS } from '@mg/shared/defaults';
import { eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { listAiCustomProxies } from './ai/providers';
import {
  createChatGatewayRoutes,
  createChatGatewayRuntime,
  dispatchPush,
  listChatCustomProxies,
  lookupGatewayDeliveries,
  type ChatGatewayRuntime,
} from './chat';
import { UNIFIED_DATABASE_FILENAME, openAppDatabase, type AppDatabaseHandle } from './database';
import { ServerEventBus } from './events';
import {
  createWebhookHubAdminApp,
  createWebhookHubPublicApp,
  createWebhookHubRuntime,
  type ChatGatewayPort,
  type MailSourcePort,
  type WebhookHubRuntime,
} from './hub-app';
import {
  createMailCollectorRoutes,
  createMailCollectorRuntime,
  listMailCustomProxies,
  listMailboxSummaries,
  mailAccounts,
  type MailCollectorRuntime,
} from './mail';
import { MAIL_POLLER_DEFAULTS } from './mail/defaults';
import { listMessageDeliveries } from './message-deliveries';
import { ProxyHealthMonitor, type MonitoredProxyRef } from './proxy-monitor';
import { getDefaultProxyUrl, getSystemOneConfig } from './settings';
import { SystemAlertNotifier } from './system-alerts';

export interface StartApplicationOptions extends RuntimePathOptions {
  secrets?: RuntimeSecrets;
  dataDir?: string;
  localMode?: boolean;
  publicHost?: string;
  publicPort?: number;
  adminHost?: string;
  adminPort?: number;
  adminBasePath?: string;
  distRoot?: string;
  cookieSecure?: boolean;
  /** Disables background workers (tests may drive them manually). */
  disableWorkers?: boolean;
  providerFetch?: NonNullable<Parameters<typeof createChatGatewayRuntime>[0]>['fetch'];
}

export interface ApplicationHandle {
  readonly publicServer: Bun.Server<undefined>;
  readonly adminServer: Bun.Server<undefined>;
  readonly runtime: WebhookHubRuntime;
  readonly mailRuntime: MailCollectorRuntime;
  readonly chatRuntime: ChatGatewayRuntime;
  readonly publicUrl: string;
  readonly adminUrl: string;
  stop(): Promise<void>;
}

export interface DevBackendHandle {
  readonly publicServer: Bun.Server<undefined>;
  readonly runtime: WebhookHubRuntime;
  readonly mailRuntime: MailCollectorRuntime;
  readonly chatRuntime: ChatGatewayRuntime;
  readonly fetch: (request: Request, env?: unknown) => Promise<Response>;
  stop(): Promise<void>;
}

function createInProcessChatGatewayPort(runtime: ChatGatewayRuntime): ChatGatewayPort {
  return {
    dispatch(request, requestId) {
      const result = dispatchPush(runtime, request, requestId);
      if (result.status !== 202) {
        throw new Error(result.data.error);
      }
      return result.data;
    },
    retryDelivery: (deliveryId) => {
      const outcome = runtime.worker.redriveJob(deliveryId);
      if (!outcome.ok) {
        if (outcome.reason === 'not_found') {
          return {
            status: 404,
            data: { ok: false, error: 'Delivery job not found' },
          };
        }
        return {
          status: 409,
          data: {
            ok: false,
            error: `Delivery job in status "${outcome.currentStatus ?? 'unknown'}" cannot be redriven`,
          },
        };
      }
      return { status: 200, data: { ok: true, delivery: outcome.job } };
    },
    lookupDeliveries: (params) => ({
      ok: true,
      deliveries: lookupGatewayDeliveries(runtime, {
        ...(params.dispatchIds ? { dispatchIds: params.dispatchIds } : {}),
        ...(params.eventIds ? { eventIds: params.eventIds } : {}),
      }),
    }),
  };
}

function createInProcessMailSourcePort(runtime: MailCollectorRuntime): MailSourcePort {
  return {
    listMailboxes: () => ({
      sourceKey: 'mail-collector' as const,
      mailboxes: listMailboxSummaries(runtime.db, runtime.secrets.encryptKey),
      fetchedAt: runtime.now(),
    }),
  };
}

/**
 * Wraps a Hono app for `Bun.serve`, attaching the peer IP and forwarding the `Bun.Server`
 * instance as `c.env` so routes (e.g. live Dry-Run) can adjust per-request idle timeouts.
 */
function createBunFetchHandler(
  getApp: () => Hono | undefined,
): (request: Request, server: Bun.Server<undefined>) => Response | Promise<Response> {
  return (request, server) => {
    attachRequestRemoteIp(request, server.requestIP(request)?.address);
    const app = getApp();
    if (!app) throw new Error('HTTP app is not ready');
    return app.fetch(request, server);
  };
}

interface ComposedRuntimes {
  appDb: AppDatabaseHandle;
  runtime: WebhookHubRuntime;
  mailRuntime: MailCollectorRuntime;
  chatRuntime: ChatGatewayRuntime;
  proxyMonitor: ProxyHealthMonitor;
  publicApp: ReturnType<typeof createWebhookHubPublicApp>;
  adminApp: ReturnType<typeof createWebhookHubAdminApp>;
}

function composeRuntimes(options: {
  secrets: RuntimeSecrets;
  appDb: AppDatabaseHandle;
  adminHost: string;
  adminPort: number;
  adminBasePath: string;
  publicHost: string;
  publicPort: number;
  distRoot?: string;
  cookieSecure?: boolean;
  disableWorkers?: boolean;
  providerFetch?: NonNullable<Parameters<typeof createChatGatewayRuntime>[0]>['fetch'];
  applyIngressBind: (target: { host: string; port: number }) => Promise<void>;
}): ComposedRuntimes {
  const { secrets, appDb } = options;
  const logger = createServiceLogger({ service: 'message-gateway' });
  const events = new ServerEventBus();
  const alertsRef: { current?: SystemAlertNotifier } = {};
  const proxyMonitorRef: { current?: ProxyHealthMonitor } = {};
  const previousMailModes = new Map<string, string>();
  const checkCustomProxy = async (rawUrl: string) => {
    if (!proxyMonitorRef.current) return { ok: true as const };
    const result = await proxyMonitorRef.current.checkUrl(rawUrl, {
      immediateFailure: true,
      suppressAlerts: true,
    });
    if (result.ok) return { ok: true as const };
    return { ok: false as const, error: result.error ?? 'Proxy unavailable' };
  };

  const chatRuntime = createChatGatewayRuntime({
    logger,
    ...(options.providerFetch ? { fetch: options.providerFetch } : {}),
    db: appDb.chatDb,
    secrets,
    startWorker: false,
    checkCustomProxy,
    onDeliveryChange: (ids) => {
      events.emit({ type: 'delivery.changed', ids });
    },
    onDeadLetter: (info) => {
      void alertsRef.current?.notify({
        key: `delivery_dead_letter:${info.channelAlias}:${info.errorCode}`,
        kind: 'delivery_dead_letter',
        title: `消息投递失败（${info.channelAlias}）`,
        content: `渠道 **${info.channelAlias}**（${info.providerType}）投递进入死信队列。\n\n- 错误码：\`${info.errorCode}\`\n- 详情：${info.error}`,
      });
    },
    onBindingSessionChange: (session) => {
      events.emit({
        type: 'binding.session',
        sessionId: session.id,
        status: session.status,
      });
    },
  });
  const chatRoutes = createChatGatewayRoutes(chatRuntime);

  const describeMailAccount = (accountId: string): string => {
    const mailbox = appDb.mailDb.db
      .select({ name: mailAccounts.name, email: mailAccounts.emailAddress })
      .from(mailAccounts)
      .where(eq(mailAccounts.id, accountId))
      .get();
    return mailbox ? `${mailbox.name} (${mailbox.email})` : accountId;
  };

  const mailRuntime = createMailCollectorRuntime({
    logger,
    db: appDb.mailDb,
    secrets,
    startWorkers: false,
    checkCustomProxy,
    onMonitoringChange: (monitoring) => {
      events.emit({ type: 'mail.monitoring', monitoring });
      for (const [accountId, snap] of Object.entries(monitoring)) {
        const prevMode = previousMailModes.get(accountId);
        previousMailModes.set(accountId, snap.mode);
        if (snap.mode === 'error' && prevMode !== 'error') {
          const label = describeMailAccount(accountId);
          void alertsRef.current?.notify({
            key: `mail_error:${accountId}`,
            kind: 'mail_error',
            title: '邮箱采集异常',
            content: `邮箱账号 **${label}** 进入异常状态，请检查网络、代理或授权凭证。`,
            preferDirect: false,
          });
        } else if (snap.mode === 'idle' && prevMode === 'error') {
          alertsRef.current?.clearCooldown(`mail_error:${accountId}`);
        }
      }
    },
    onAccountUnreachable: (info) => {
      const label = describeMailAccount(info.accountId);
      const state =
        info.reason === 'backoff_exhausted'
          ? `重连退避已达上限（${MAIL_POLLER_DEFAULTS.maxReconnectDelayMs / 60_000} 分钟）后仍然连接失败`
          : `连续采集失败已超过 ${MAIL_POLLER_DEFAULTS.failureAlertMs / 60_000} 分钟`;
      void alertsRef.current?.notify({
        key: `mail_unreachable:${info.accountId}`,
        kind: 'mail_unreachable',
        title: '邮箱持续无法连接',
        content: `邮箱账号 **${label}** 持续无法连接，请检查网络、代理或授权凭证。\n\n- 原因：${info.error ?? '连接失败'}\n- 状态：${state}\n- 系统已优先通过直连渠道（或直连绕过代理）发送此告警。`,
        preferDirect: true,
      });
    },
    onAccountReachable: (accountId) => {
      alertsRef.current?.clearCooldown(`mail_unreachable:${accountId}`);
    },
    onPollLog: (accountId) => {
      events.emit({ type: 'mail.logs', accountId });
    },
    onOutboxChange: (ids) => {
      events.emit({ type: 'outbox.changed', ids });
    },
    deliverToHub: (input) =>
      runtime.ingestMailEvent({
        rawBody: input.payloadJson,
        generation: input.generation,
        ...(input.enqueuedAt ? { enqueuedAt: input.enqueuedAt } : {}),
      }),
  });
  const mailRoutes = createMailCollectorRoutes(mailRuntime);

  const runtime = createWebhookHubRuntime({
    logger,
    db: appDb.hubDb,
    secrets,
    events,
    adminPort: options.adminPort,
    defaultPublicBind: { host: options.publicHost, port: options.publicPort },
    applyIngressBind: options.applyIngressBind,
    gateway: createInProcessChatGatewayPort(chatRuntime),
    mailSources: createInProcessMailSourcePort(mailRuntime),
  });

  const alerts = new SystemAlertNotifier({
    chatRuntime,
    logger,
    getProxyState: (url) => proxyMonitorRef.current?.getState(url) ?? 'unknown',
  });
  alertsRef.current = alerts;

  const collectMonitoredProxies = (): MonitoredProxyRef[] => {
    const refs: MonitoredProxyRef[] = [];
    const globalProxy = getDefaultProxyUrl(runtime.db, secrets.encryptKey);
    if (globalProxy) refs.push({ url: globalProxy, source: 'global' });

    const sysOne = getSystemOneConfig(runtime.db, secrets.encryptKey);
    if (sysOne.enabled && sysOne.proxyMode === 'custom' && sysOne.proxyUrl) {
      refs.push({ url: sysOne.proxyUrl, source: 'systemone' });
    }

    refs.push(
      ...listAiCustomProxies(runtime.db, secrets.encryptKey),
      ...listMailCustomProxies(mailRuntime.db, secrets.encryptKey),
      ...listChatCustomProxies(chatRuntime.db, secrets.encryptKey),
    );
    return refs;
  };

  const alertedProxyDownKeys = new Set<string>();
  const proxyMonitor = new ProxyHealthMonitor({
    listMonitoredProxies: collectMonitoredProxies,
    getGlobalProxyUrl: () => getDefaultProxyUrl(runtime.db, secrets.encryptKey),
    getLastAlert: () => alerts.getLastAlert(),
    logger,
    onSnapshotChange: (snapshot) => {
      events.emit({ type: 'proxy.status', snapshot });
    },
    onTransition: (event) => {
      const targetList = event.sources.join(', ');
      const downKey = `proxy_down:${event.redactedUrl}`;
      if (event.kind === 'proxy_down') {
        void alerts
          .notify({
            key: downKey,
            kind: 'proxy_down',
            title: '代理不可用告警',
            content: `检测到代理 **\`${event.redactedUrl}\`** 连续探测失败，已影响：${targetList || '未知模块'}。\n\n- 原因：${event.error ?? '探测失败'}\n- 系统已优先通过直连渠道（或直连绕过代理）发送此告警，请及时检查代理或切换直连。`,
            preferDirect: true,
          })
          .then((summary) => {
            if (summary) alertedProxyDownKeys.add(downKey);
          });
      } else if (alertedProxyDownKeys.delete(downKey)) {
        void alerts.notify({
          key: `proxy_recovered:${event.redactedUrl}`,
          kind: 'proxy_recovered',
          title: '代理已恢复可用',
          content: `代理 **\`${event.redactedUrl}\`** 已连续稳定恢复（延迟 ${event.latencyMs} ms），相关模块：${targetList || '未知模块'}。`,
          preferDirect: false,
        });
      }
    },
  });
  proxyMonitorRef.current = proxyMonitor;
  runtime.proxyMonitor = proxyMonitor;

  const envCookieSecure = /^(1|true|yes)$/i.test((Bun.env.COOKIE_SECURE ?? '').trim());
  const cookieSecure = options.cookieSecure ?? envCookieSecure;
  const adminApp = createWebhookHubAdminApp(runtime, {
    listMessageDeliveries: (query) =>
      Response.json(listMessageDeliveries(runtime, mailRuntime, chatRuntime, query)),
    onProxyChanged: () => {
      mailRuntime.scheduler.refresh();
      void proxyMonitor.refresh();
    },
    onMailAccountsChanged: () => {
      mailRuntime.scheduler.refreshAll();
    },
    ...(options.distRoot ? { distRoot: options.distRoot } : {}),
    ...(options.adminBasePath ? { basePath: options.adminBasePath } : {}),
    cookieSecure,
    moduleApps: [
      { prefix: '/api/mail', app: mailRoutes },
      { prefix: '/api/chat', app: chatRoutes },
    ],
  });
  const publicApp = createWebhookHubPublicApp(runtime, { cookieSecure });

  if (!options.disableWorkers) {
    mailRuntime.startWorkers();
    chatRuntime.worker.start();
    proxyMonitor.start();
  }

  return { appDb, runtime, mailRuntime, chatRuntime, proxyMonitor, publicApp, adminApp };
}

function resolveEndpoints(options: StartApplicationOptions): {
  publicHost: string;
  publicPort: number;
  adminHost: string;
  adminPort: number;
  adminBasePath: string;
} {
  const env = options.env ?? process.env;
  return {
    publicHost: options.publicHost ?? env.WEBHOOK_HUB_PUBLIC_HOST ?? DEFAULT_LISTEN_HOST,
    publicPort:
      options.publicPort ?? Number(env.WEBHOOK_HUB_PUBLIC_PORT ?? DEFAULT_PORTS.webhookHubPublic),
    adminHost: options.adminHost ?? env.WEBHOOK_HUB_ADMIN_HOST ?? DEFAULT_LISTEN_HOST,
    adminPort:
      options.adminPort ?? Number(env.WEBHOOK_HUB_ADMIN_PORT ?? DEFAULT_PORTS.webhookHubAdmin),
    adminBasePath: normalizeBasePath(options.adminBasePath ?? env.WEBHOOK_HUB_ADMIN_BASE_PATH),
  };
}

function resolveSecrets(options: StartApplicationOptions): RuntimeSecrets {
  if (options.secrets) return options.secrets;
  return loadRuntimeSecrets({
    ...(options.argv !== undefined ? { argv: options.argv } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(options.execPath !== undefined ? { execPath: options.execPath } : {}),
    ...(options.isStandalone !== undefined ? { isStandalone: options.isStandalone } : {}),
    ...(options.dataDir !== undefined ? { dataDir: options.dataDir } : {}),
    ...(options.localMode !== undefined ? { localMode: options.localMode } : {}),
  });
}

async function stopComposed(composed: ComposedRuntimes): Promise<void> {
  composed.proxyMonitor.stop();
  await composed.mailRuntime.close();
  composed.runtime.close();
  await composed.chatRuntime.close();
  composed.appDb.close();
}

async function startComposed(
  options: StartApplicationOptions,
  bindAdmin: boolean,
): Promise<{
  composed: ComposedRuntimes;
  stop: () => Promise<void>;
  publicServer: Bun.Server<undefined>;
  adminServer?: Bun.Server<undefined>;
  endpoints: {
    publicHost: string;
    publicPort: number;
    adminHost: string;
    adminPort: number;
    adminBasePath: string;
  };
}> {
  const endpoints = resolveEndpoints(options);
  const secrets = resolveSecrets(options);
  const appDb = openAppDatabase(path.join(secrets.dataDir, UNIFIED_DATABASE_FILENAME));

  let publicServer: Bun.Server<undefined> | undefined;
  const publicAppRef: { current?: Hono } = {};
  const publicFetch = createBunFetchHandler(() => publicAppRef.current);

  async function rebindPublicListener(target: { host: string; port: number }): Promise<void> {
    const previous = publicServer
      ? { hostname: publicServer.hostname, port: publicServer.port }
      : { hostname: endpoints.publicHost, port: endpoints.publicPort };
    if (publicServer) await publicServer.stop(true);
    try {
      publicServer = Bun.serve({
        hostname: target.host,
        port: target.port,
        fetch: publicFetch,
      });
    } catch (err) {
      try {
        publicServer = Bun.serve({
          ...previous,
          fetch: publicFetch,
        });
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

  let composed: ComposedRuntimes;
  try {
    composed = composeRuntimes({
      secrets,
      appDb,
      adminHost: endpoints.adminHost,
      adminPort: endpoints.adminPort,
      adminBasePath: endpoints.adminBasePath,
      publicHost: endpoints.publicHost,
      publicPort: endpoints.publicPort,
      ...(options.distRoot !== undefined ? { distRoot: options.distRoot } : {}),
      ...(options.cookieSecure !== undefined ? { cookieSecure: options.cookieSecure } : {}),
      ...(options.disableWorkers !== undefined ? { disableWorkers: options.disableWorkers } : {}),
      providerFetch: options.providerFetch,
      applyIngressBind: rebindPublicListener,
    });
  } catch (err) {
    appDb.close();
    throw err;
  }
  publicAppRef.current = composed.publicApp;

  let adminServer: Bun.Server<undefined> | undefined;
  let shutdown: Promise<void> | undefined;
  const stop = () =>
    (shutdown ??= (async () => {
      // Terminate active SSE streams before stopping HTTP listeners so sockets close immediately.
      composed.runtime.events.close();
      try {
        await Promise.all([publicServer?.stop(true), adminServer?.stop(true)]);
      } finally {
        await stopComposed(composed);
      }
    })());
  const startupBind = composed.runtime.network.startupBind();
  try {
    publicServer = Bun.serve({
      hostname: startupBind.host,
      port: startupBind.port,
      fetch: publicFetch,
    });
    composed.runtime.network.markApplied(startupBind);
  } catch (err) {
    composed.runtime.logger.error('server', 'Failed to start public listener', {
      host: startupBind.host,
      port: startupBind.port,
      error: err,
    });
    composed.runtime.logger.flush();
    await stop();
    throw err;
  }

  if (bindAdmin) {
    try {
      adminServer = Bun.serve({
        hostname: endpoints.adminHost,
        port: endpoints.adminPort,
        idleTimeout: 30,
        fetch: createBunFetchHandler(() => composed.adminApp),
      });
    } catch (err) {
      composed.runtime.logger.error('server', 'Failed to start admin listener', {
        host: endpoints.adminHost,
        port: endpoints.adminPort,
        error: err,
      });
      composed.runtime.logger.flush();
      await stop();
      throw err;
    }
  }

  if (!publicServer) throw new Error('Failed to start public listener');
  return {
    composed,
    stop,
    get publicServer() {
      if (!publicServer) throw new Error('Ingress unavailable');
      return publicServer;
    },
    ...(adminServer ? { adminServer } : {}),
    endpoints,
  };
}

export async function startApplication(
  options: StartApplicationOptions = {},
): Promise<ApplicationHandle> {
  const servers = await startComposed(options, true);
  const { composed, adminServer, endpoints } = servers;
  if (!adminServer) throw new Error('Admin listener unavailable');

  const adminUrl = `http://${adminServer.hostname ?? endpoints.adminHost}:${adminServer.port ?? endpoints.adminPort}${endpoints.adminBasePath}`;

  return {
    get publicServer() {
      return servers.publicServer;
    },
    adminServer,
    runtime: composed.runtime,
    mailRuntime: composed.mailRuntime,
    chatRuntime: composed.chatRuntime,
    get publicUrl() {
      return `http://${servers.publicServer.hostname ?? endpoints.publicHost}:${servers.publicServer.port ?? endpoints.publicPort}`;
    },
    adminUrl,
    stop: servers.stop,
  };
}

export async function startDevBackend(
  options: StartApplicationOptions = {},
): Promise<DevBackendHandle> {
  const servers = await startComposed(
    { ...options, disableWorkers: options.disableWorkers ?? false },
    false,
  );
  const { composed } = servers;

  return {
    get publicServer() {
      return servers.publicServer;
    },
    runtime: composed.runtime,
    mailRuntime: composed.mailRuntime,
    chatRuntime: composed.chatRuntime,
    fetch: async (request, env) => composed.adminApp.fetch(request, env),
    stop: servers.stop,
  };
}
