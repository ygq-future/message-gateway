import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  APP_VERSION,
  REQUIRED_PRODUCTION_SECRET_ENV_VARS,
  attachRequestRemoteIp,
  createServiceLogger,
  decryptStoredProxyUrl,
  loadRuntimeSecrets,
  normalizeBasePath,
  pushDispatchResponseSchema,
  type RuntimeSecrets,
  type RuntimePathOptions,
} from '@mg/shared';
import { DEFAULT_LISTEN_HOST, DEFAULT_PORTS } from '@mg/shared/defaults';
import { eq } from 'drizzle-orm';
import { providerProxyAad } from './ai/providers';
import {
  createChatGatewayApp,
  createChatGatewayRuntime,
  dispatchPush,
  listChannelSummaries,
  lookupGatewayDeliveries,
  type ChatGatewayRuntime,
} from './chat';
import { providerAccounts } from './chat/db';
import { providerAccountProxyAad } from './chat/providers/types';
import { aiProviders } from './db/schema';
import {
  createMailCollectorApp,
  createMailCollectorRuntime,
  listMailboxSummaries,
  type MailCollectorRuntime,
} from './mail';
import { mailAccountProxyAad } from './mail/accounts';
import { mailAccounts } from './mail/db';
import { ProxyHealthMonitor, type MonitoredProxyRef } from './proxy-monitor';
import { getDefaultProxyUrl, getSystemOneConfig } from './settings';
import { SystemAlertNotifier } from './system-alerts';
import {
  createWebhookHubAdminApp,
  createWebhookHubPublicApp,
  createWebhookHubRuntime,
  type ChatGatewayPort,
  type MailSourcePort,
  type WebhookHubRuntime,
} from './hub-app';
import { prepareDatabase } from './database';
import { ServerEventBus } from './events';
import { listMessageDeliveries } from './message-deliveries';
import {
  isExistingInstanceRunning,
  showWindowsErrorDialog,
  startWindowsTray,
  type WindowsTrayHandle,
} from './tray-windows';

export interface LauncherOptions {
  showVersion: boolean;
}

export function parseLauncherArgs(argv: readonly string[]): LauncherOptions {
  let showVersion = false;
  for (const arg of argv) {
    if (arg === '--version' || arg === '-v') showVersion = true;
  }
  return { showVersion };
}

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
  readonly fetch: (request: Request) => Promise<Response>;
  stop(): Promise<void>;
}

function createInProcessChatGatewayPort(runtime: ChatGatewayRuntime): ChatGatewayPort {
  return {
    listChannels: () =>
      Promise.resolve({
        channels: listChannelSummaries(runtime, { includeDisabled: true, detailed: true }),
        fetchedAt: runtime.now(),
        stale: false,
      }),
    dispatch(request, requestId) {
      const result = dispatchPush(runtime, request, requestId);
      if (result.status >= 300 || result.data.ok !== true) {
        const message =
          typeof result.data.error === 'string' ? result.data.error : 'dispatch failed';
        return Promise.reject(new Error(message));
      }
      return Promise.resolve(pushDispatchResponseSchema.parse(result.data));
    },
    retryDelivery: (deliveryId) => {
      const outcome = runtime.worker.redriveJob(deliveryId);
      if (!outcome.ok) {
        if (outcome.reason === 'not_found') {
          return Promise.resolve({
            status: 404,
            data: { ok: false, error: 'Delivery job not found' },
          });
        }
        return Promise.resolve({
          status: 409,
          data: {
            ok: false,
            error: `Delivery job in status "${outcome.currentStatus ?? 'unknown'}" cannot be redriven`,
          },
        });
      }
      return Promise.resolve({ status: 200, data: { ok: true, delivery: outcome.job } });
    },
    lookupDeliveries: (params) =>
      Promise.resolve({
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
    listMailboxes: () =>
      Promise.resolve({
        sourceKey: 'mail-collector' as const,
        mailboxes: listMailboxSummaries(runtime.db, runtime.secrets.encryptKey),
        fetchedAt: runtime.now(),
      }),
  };
}

interface ComposedRuntimes {
  runtime: WebhookHubRuntime;
  mailRuntime: MailCollectorRuntime;
  chatRuntime: ChatGatewayRuntime;
  proxyMonitor: ProxyHealthMonitor;
  publicApp: ReturnType<typeof createWebhookHubPublicApp>;
  adminApp: ReturnType<typeof createWebhookHubAdminApp>;
}

function composeRuntimes(options: {
  secrets: RuntimeSecrets;
  dbPath: string;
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
  const { secrets, dbPath } = options;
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
    dbPath,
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
  const chatApp = createChatGatewayApp(chatRuntime);

  const mailRuntime = createMailCollectorRuntime({
    logger,
    dbPath,
    secrets,
    startWorkers: false,
    checkCustomProxy,
    onMonitoringChange: (monitoring) => {
      events.emit({ type: 'mail.monitoring', monitoring });
      for (const [accountId, snap] of Object.entries(monitoring)) {
        const prevMode = previousMailModes.get(accountId);
        previousMailModes.set(accountId, snap.mode);
        if (snap.mode === 'error' && prevMode !== 'error') {
          const mailbox = mailRuntime.db.db
            .select({ name: mailAccounts.name, email: mailAccounts.emailAddress })
            .from(mailAccounts)
            .where(eq(mailAccounts.id, accountId))
            .get();
          const label = mailbox ? `${mailbox.name} (${mailbox.email})` : accountId;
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
    onPollLog: (accountId) => {
      events.emit({ type: 'mail.logs', accountId });
    },
    onOutboxChange: (ids) => {
      events.emit({ type: 'outbox.changed', ids });
    },
    deliverToHub: (input) => {
      return runtime.ingestMailEvent({
        rawBody: input.payloadJson,
        contentType: input.contentType,
        headers: input.headers,
        generation: input.generation,
      });
    },
  });
  const mailApp = createMailCollectorApp(mailRuntime);

  const runtime = createWebhookHubRuntime({
    logger,
    dbPath,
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

    const aiRows = runtime.db.db
      .select({
        id: aiProviders.id,
        name: aiProviders.name,
        enabled: aiProviders.enabled,
        proxyMode: aiProviders.proxyMode,
        proxyUrl: aiProviders.proxyUrl,
      })
      .from(aiProviders)
      .where(eq(aiProviders.enabled, true))
      .all();
    for (const row of aiRows) {
      if (row.proxyMode !== 'custom' || !row.proxyUrl) continue;
      const plain = decryptStoredProxyUrl(
        row.proxyUrl,
        secrets.encryptKey,
        providerProxyAad(row.id),
      );
      if (plain) refs.push({ url: plain, source: `ai:${row.name}` });
    }

    const mailRows = mailRuntime.db.db
      .select({
        id: mailAccounts.id,
        name: mailAccounts.name,
        enabled: mailAccounts.enabled,
        proxyMode: mailAccounts.proxyMode,
        proxyUrl: mailAccounts.proxyUrl,
      })
      .from(mailAccounts)
      .where(eq(mailAccounts.enabled, true))
      .all();
    for (const row of mailRows) {
      if (row.proxyMode !== 'custom' || !row.proxyUrl) continue;
      const plain = decryptStoredProxyUrl(
        row.proxyUrl,
        secrets.encryptKey,
        mailAccountProxyAad(row.id),
      );
      if (plain) refs.push({ url: plain, source: `mail:${row.name}` });
    }

    const chatRows = chatRuntime.db.db
      .select({
        id: providerAccounts.id,
        name: providerAccounts.name,
        enabled: providerAccounts.enabled,
        proxyMode: providerAccounts.proxyMode,
        proxyUrl: providerAccounts.proxyUrl,
      })
      .from(providerAccounts)
      .where(eq(providerAccounts.enabled, true))
      .all();
    for (const row of chatRows) {
      if (row.proxyMode !== 'custom' || !row.proxyUrl) continue;
      const plain = decryptStoredProxyUrl(
        row.proxyUrl,
        secrets.encryptKey,
        providerAccountProxyAad(row.id),
      );
      if (plain) refs.push({ url: plain, source: `chat:${row.name}` });
    }
    return refs;
  };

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
      if (event.kind === 'proxy_down') {
        void alerts.notify({
          key: `proxy_down:${event.redactedUrl}`,
          kind: 'proxy_down',
          title: '代理不可用告警',
          content: `检测到代理 **\`${event.redactedUrl}\`** 连续探测失败，已影响：${targetList || '未知模块'}。\n\n- 原因：${event.error ?? '探测失败'}\n- 系统已优先通过直连渠道（或直连绕过代理）发送此告警，请及时检查代理或切换直连。`,
          preferDirect: true,
        });
      } else {
        void alerts.notify({
          key: `proxy_recovered:${event.redactedUrl}`,
          clearCooldownKey: `proxy_down:${event.redactedUrl}`,
          bypassCooldown: true,
          kind: 'proxy_recovered',
          title: '代理已恢复可用',
          content: `代理 **\`${event.redactedUrl}\`** 已恢复连通（延迟 ${event.latencyMs} ms），相关模块：${targetList || '未知模块'}。`,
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
    listMessageDeliveries: async (query) =>
      Response.json(await listMessageDeliveries(runtime, mailRuntime, chatRuntime, query)),
    onProxyChanged: () => {
      mailRuntime.scheduler.refresh();
      void proxyMonitor.refresh();
    },
    ...(options.distRoot ? { distRoot: options.distRoot } : {}),
    ...(options.adminBasePath ? { basePath: options.adminBasePath } : {}),
    cookieSecure,
    moduleApps: [
      { prefix: '/api/mail', app: mailApp },
      { prefix: '/api/chat', app: chatApp },
    ],
  });
  const publicApp = createWebhookHubPublicApp(runtime, { cookieSecure });

  if (!options.disableWorkers) {
    mailRuntime.startWorkers();
    chatRuntime.worker.start();
    proxyMonitor.start();
  }

  return { runtime, mailRuntime, chatRuntime, proxyMonitor, publicApp, adminApp };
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
  const dbPath = prepareDatabase(secrets);

  let publicServer: Bun.Server<undefined> | undefined;
  const publicFetchRef: { current?: (request: Request) => Response | Promise<Response> } = {};
  async function rebindPublicListener(target: { host: string; port: number }): Promise<void> {
    const previous = publicServer
      ? { hostname: publicServer.hostname, port: publicServer.port }
      : { hostname: endpoints.publicHost, port: endpoints.publicPort };
    if (publicServer) await publicServer.stop(true);
    try {
      publicServer = Bun.serve({
        hostname: target.host,
        port: target.port,
        fetch: (request, server) => {
          attachRequestRemoteIp(request, server.requestIP(request)?.address);
          if (!publicFetchRef.current) throw new Error('Public app is not ready');
          return publicFetchRef.current(request);
        },
      });
    } catch (err) {
      try {
        publicServer = Bun.serve({
          ...previous,
          fetch: (request, server) => {
            attachRequestRemoteIp(request, server.requestIP(request)?.address);
            if (!publicFetchRef.current) throw new Error('Public app is not ready');
            return publicFetchRef.current(request);
          },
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

  const composed = composeRuntimes({
    secrets,
    dbPath,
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
  publicFetchRef.current = (request) => composed.publicApp.fetch(request);

  let adminServer: Bun.Server<undefined> | undefined;
  let shutdown: Promise<void> | undefined;
  const stop = () =>
    (shutdown ??= (() => {
      // Terminate active SSE streams before stopping HTTP listeners so sockets close immediately.
      composed.runtime.events.close();
      return Promise.all([publicServer?.stop(true), adminServer?.stop(true)])
        .then(() => undefined)
        .finally(() => stopComposed(composed));
    })());
  const startupBind = composed.runtime.network.startupBind();
  try {
    publicServer = Bun.serve({
      hostname: startupBind.host,
      port: startupBind.port,
      fetch: (request, server) => {
        attachRequestRemoteIp(request, server.requestIP(request)?.address);
        return composed.publicApp.fetch(request);
      },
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
        fetch: (request, server) => {
          attachRequestRemoteIp(request, server.requestIP(request)?.address);
          return composed.adminApp.fetch(request);
        },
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

async function stopComposed(composed: ComposedRuntimes): Promise<void> {
  composed.proxyMonitor.stop();
  await composed.mailRuntime.close();
  composed.runtime.close();
  await composed.chatRuntime.close();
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
    fetch: async (request) => composed.adminApp.fetch(request),
    stop: servers.stop,
  };
}

function toBrowserUrl(rawUrl: string): string {
  const parsedUrl = new URL(rawUrl);
  if (parsedUrl.hostname === '0.0.0.0' || parsedUrl.hostname === '::') {
    parsedUrl.hostname = '127.0.0.1';
  }
  return parsedUrl.toString();
}

function openExternalTarget(target: string): void {
  const child =
    process.platform === 'win32'
      ? spawn('cmd', ['/c', 'start', '', target], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        })
      : process.platform === 'darwin'
        ? spawn('open', [target], { detached: true, stdio: 'ignore' })
        : spawn('xdg-open', [target], { detached: true, stdio: 'ignore' });
  child.unref();
}

function resolveConfiguredAdminUrl(env: NodeJS.ProcessEnv): string {
  const host = env.WEBHOOK_HUB_ADMIN_HOST?.trim() || '127.0.0.1';
  const port = env.WEBHOOK_HUB_ADMIN_PORT?.trim() || '3001';
  const basePath = normalizeBasePath(env.WEBHOOK_HUB_ADMIN_BASE_PATH);
  return toBrowserUrl(`http://${host}:${port}${basePath}`);
}

export async function runLauncher(
  argv: readonly string[] = process.argv.slice(2),
): Promise<ApplicationHandle | undefined> {
  const options = parseLauncherArgs(argv);
  if (options.showVersion) {
    console.log(`message-gateway v${APP_VERSION}`);
    return undefined;
  }
  const shouldOpenBrowser =
    Bun.isStandaloneExecutable &&
    !argv.includes('--no-open') &&
    process.env.MG_NO_OPEN !== '1' &&
    !process.env.CI;
  const hasProductionSecretEnv = REQUIRED_PRODUCTION_SECRET_ENV_VARS.some(
    (key) => (process.env[key]?.trim().length ?? 0) > 0,
  );
  const autoLocalMode =
    Bun.isStandaloneExecutable &&
    !argv.includes('--local') &&
    process.env.MG_LOCAL_MODE === undefined &&
    !hasProductionSecretEnv;

  let handle: ApplicationHandle;
  try {
    handle = await startApplication({
      argv,
      ...(autoLocalMode ? { localMode: true } : {}),
    });
  } catch (err) {
    // When double-clicked again while already running in tray, open the existing console and exit.
    if (shouldOpenBrowser) {
      const candidateAdminUrl = resolveConfiguredAdminUrl(process.env);
      if (await isExistingInstanceRunning(candidateAdminUrl)) {
        try {
          openExternalTarget(candidateAdminUrl);
        } catch {
          // Ignore browser-launch failures when handing off to the existing instance.
        }
        return undefined;
      }
    }
    throw err;
  }

  handle.runtime.logger.info(
    'server',
    `Listening on public=${handle.publicUrl} admin=${handle.adminUrl}`,
    { logLevel: handle.runtime.logger.level },
  );
  const browserUrl = toBrowserUrl(handle.adminUrl);
  const dataDir = handle.runtime.secrets.dataDir;
  let tray: WindowsTrayHandle | null = null;
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    tray?.stop();
    handle.runtime.logger.info('server', 'Received shutdown signal, draining connections');
    const failsafe = setTimeout(() => process.exit(0), 3000);
    failsafe.unref();
    void handle.stop().finally(() => {
      clearTimeout(failsafe);
      process.exit(0);
    });
  };

  if (
    Bun.isStandaloneExecutable &&
    process.platform === 'win32' &&
    !argv.includes('--no-tray') &&
    process.env.MG_NO_TRAY !== '1' &&
    !process.env.CI
  ) {
    tray = startWindowsTray({
      tooltip: `Message Gateway v${APP_VERSION}`,
      onOpenConsole: () => {
        try {
          openExternalTarget(browserUrl);
        } catch (err) {
          handle.runtime.logger.warn('server', 'Failed to open browser from tray', { error: err });
        }
      },
      onOpenDataDir: () => {
        try {
          openExternalTarget(dataDir);
        } catch (err) {
          handle.runtime.logger.warn('server', 'Failed to open data directory from tray', {
            error: err,
          });
        }
      },
      onExit: shutdown,
      onError: (err) => {
        handle.runtime.logger.warn('server', 'Windows system tray error', { error: err });
      },
    });
  }

  if (shouldOpenBrowser) {
    try {
      openExternalTarget(browserUrl);
    } catch (err) {
      handle.runtime.logger.warn('server', 'Failed to open browser automatically', {
        url: browserUrl,
        error: err,
      });
    }
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGBREAK', shutdown);
  process.on('SIGHUP', shutdown);
  return handle;
}

function reportFatalStartupError(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  console.error(message);
  if (!Bun.isStandaloneExecutable || process.platform !== 'win32') return;
  const logDir = path.join(path.dirname(process.execPath), 'data');
  const logFile = path.join(logDir, 'startup-error.log');
  try {
    mkdirSync(logDir, { recursive: true });
    appendFileSync(logFile, `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // Best-effort diagnostic logging only.
  }
  if (!process.env.CI && process.env.MG_NO_DIALOG !== '1') {
    showWindowsErrorDialog('Message Gateway 启动失败', `${message}\n\n错误日志：${logFile}`);
  }
}

if (import.meta.main) {
  void runLauncher().catch((err: unknown) => {
    reportFatalStartupError(err);
    process.exit(1);
  });
}
