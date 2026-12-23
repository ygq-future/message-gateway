import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  APP_VERSION,
  REQUIRED_PRODUCTION_SECRET_ENV_VARS,
  attachRequestRemoteIp,
  createServiceLogger,
  loadRuntimeSecrets,
  normalizeBasePath,
  pushDispatchResponseSchema,
  type RuntimeSecrets,
  type RuntimePathOptions,
} from '@mg/shared';
import { DEFAULT_LISTEN_HOST, DEFAULT_PORTS } from '@mg/shared/defaults';
import {
  createChatGatewayApp,
  createChatGatewayRuntime,
  dispatchPush,
  listChannelSummaries,
  lookupGatewayDeliveries,
  type ChatGatewayRuntime,
} from './chat';
import {
  createMailCollectorApp,
  createMailCollectorRuntime,
  listMailboxSummaries,
  type MailCollectorRuntime,
} from './mail';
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
  const chatRuntime = createChatGatewayRuntime({
    logger,
    ...(options.providerFetch ? { fetch: options.providerFetch } : {}),
    dbPath,
    secrets,
    startWorker: false,
    onDeliveryChange: (ids) => {
      events.emit({ type: 'delivery.changed', ids });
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
    onMonitoringChange: (monitoring) => {
      events.emit({ type: 'mail.monitoring', monitoring });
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

  const envCookieSecure = /^(1|true|yes)$/i.test((Bun.env.COOKIE_SECURE ?? '').trim());
  const cookieSecure = options.cookieSecure ?? envCookieSecure;
  const adminApp = createWebhookHubAdminApp(runtime, {
    listMessageDeliveries: async (query) =>
      Response.json(await listMessageDeliveries(runtime, mailRuntime, chatRuntime, query)),
    onProxyChanged: () => mailRuntime.scheduler.refresh(),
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
  }

  return { runtime, mailRuntime, chatRuntime, publicApp, adminApp };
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
