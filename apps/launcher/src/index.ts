import {
  APP_VERSION,
  createServiceLogger,
  loadRuntimeSecrets,
  pushDispatchResponseSchema,
  type RuntimeSecrets,
  type RuntimePathOptions,
} from '@mg/shared';
import { DEFAULT_LISTEN_HOST, DEFAULT_PORTS } from '@mg/shared/defaults';
import {
  createChatGatewayApp,
  createChatGatewayRuntime,
  dispatchPush,
  getGatewayOverviewSummary,
  listChannelSummaries,
  lookupGatewayDeliveries,
  type ChatGatewayRuntime,
} from '@mg/chat-gateway';
import {
  applyMailEventStatus,
  createMailCollectorApp,
  createMailCollectorRuntime,
  listMailboxSummaries,
  lookupMailOutbox,
  type MailCollectorRuntime,
} from '@mg/mail-collector';
import {
  createWebhookHubAdminApp,
  createWebhookHubPublicApp,
  createWebhookHubRuntime,
  type ChatGatewayPort,
  type MailCallbackPort,
  type MailSourcePort,
  type WebhookHubRuntime,
} from '@mg/webhook-hub';
import { prepareDatabase } from './database';
import { listMessageDeliveries } from './message-deliveries';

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

function mapMailPath(path: string): string {
  if (path === '/internal/v1/presets') return '/api/presets';
  if (path === '/internal/v1/mailboxes') return '/api/accounts';
  if (path === '/internal/v1/mailboxes/probe') return '/api/accounts/probe';
  const match = /^\/internal\/v1\/mailboxes\/([^/]+)(\/probe|\/poll)?$/.exec(path);
  if (match) return `/api/accounts/${match[1]}${match[2] ?? ''}`;
  return path.replace(/^\/internal\/v1/, '/api');
}

function mapChatPath(method: string, path: string): string {
  if (method === 'DELETE' && path.startsWith('/internal/v1/destinations/')) {
    return path.replace('/internal/v1/destinations/', '/api/channels/');
  }
  const retry = /^\/internal\/v1\/deliveries\/([^/]+)\/retry$/.exec(path);
  if (retry) return `/api/deliveries/${retry[1]}/redrive`;
  return path.replace(/^\/internal\/v1/, '/api');
}

async function forwardToApp(
  app: { fetch: (request: Request) => Response | Promise<Response> },
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const headers = new Headers({ accept: 'application/json' });
  let requestBody: string | undefined;
  if (body !== undefined) {
    headers.set('content-type', 'application/json');
    requestBody = JSON.stringify(body);
  }
  const response = await app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      ...(requestBody !== undefined ? { body: requestBody } : {}),
    }),
  );
  const data: unknown = await response.json();
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('Invalid module response');
  return { status: response.status, data: data as Record<string, unknown> };
}

function createInProcessChatGatewayPort(
  runtime: ChatGatewayRuntime,
  app: { fetch: (request: Request) => Response | Promise<Response> },
): ChatGatewayPort {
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
    listDestinations: () =>
      Promise.resolve({
        ok: true,
        destinations: listChannelSummaries(runtime, { includeDisabled: true, detailed: true }),
        stale: false,
      }),
    forwardJson: (method, path, body) => forwardToApp(app, method, mapChatPath(method, path), body),
    lookupDeliveries: (params) =>
      Promise.resolve({
        ok: true,
        deliveries: lookupGatewayDeliveries(runtime, {
          ...(params.dispatchIds ? { dispatchIds: params.dispatchIds } : {}),
          ...(params.eventIds ? { eventIds: params.eventIds } : {}),
        }),
      }),
    getOverview: () => Promise.resolve({ ok: true, overview: getGatewayOverviewSummary(runtime) }),
  };
}

function createInProcessMailSourcePort(
  runtime: MailCollectorRuntime,
  app: { fetch: (request: Request) => Response | Promise<Response> },
): MailSourcePort {
  return {
    listMailboxes: () =>
      Promise.resolve({
        sourceKey: 'mail-collector' as const,
        mailboxes: listMailboxSummaries(runtime.db),
        fetchedAt: runtime.now(),
      }),
    forwardJson: (method, path, body) => forwardToApp(app, method, mapMailPath(path), body),
    lookupOutbox: (eventIds) => Promise.resolve(lookupMailOutbox(runtime.db, eventIds)),
  };
}

function createInProcessMailCallbackPort(runtime: MailCollectorRuntime): MailCallbackPort {
  return {
    applyStatus: (callback) => {
      try {
        return Promise.resolve(applyMailEventStatus(runtime, callback));
      } catch (err) {
        return Promise.resolve({
          ok: false,
          retryable: true,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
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
  const chatRuntime = createChatGatewayRuntime({
    logger,
    ...(options.providerFetch ? { fetch: options.providerFetch } : {}),
    dbPath,
    secrets,
    startWorker: false,
  });
  const chatApp = createChatGatewayApp(chatRuntime, {
    ...(options.distRoot ? { distRoot: options.distRoot } : {}),
  });

  const mailRuntime = createMailCollectorRuntime({
    logger,
    dbPath,
    secrets,
    startWorkers: false,
    deliverToHub: (input) => {
      return runtime.ingestMailEvent({
        rawBody: input.payloadJson,
        contentType: input.contentType,
        headers: input.headers,
        generation: input.generation,
      });
    },
  });
  const mailApp = createMailCollectorApp(mailRuntime, {
    ...(options.distRoot ? { distRoot: options.distRoot } : {}),
  });

  const runtime = createWebhookHubRuntime({
    logger,
    dbPath,
    secrets,
    adminPort: options.adminPort,
    defaultPublicBind: { host: options.publicHost, port: options.publicPort },
    applyIngressBind: options.applyIngressBind,
    gateway: createInProcessChatGatewayPort(chatRuntime, chatApp),
    mailSources: createInProcessMailSourcePort(mailRuntime, mailApp),
    mailCallbacks: createInProcessMailCallbackPort(mailRuntime),
    ...(options.disableWorkers ? { disableMailQueueWorker: true } : {}),
  });

  const adminApp = createWebhookHubAdminApp(runtime, {
    listMessageDeliveries: async (query) =>
      Response.json(await listMessageDeliveries(runtime, mailRuntime, chatRuntime, query)),
    onProxyChanged: () => mailRuntime.scheduler.refresh(),
    ...(options.distRoot ? { distRoot: options.distRoot } : {}),
    ...(options.cookieSecure !== undefined ? { cookieSecure: options.cookieSecure } : {}),
    moduleApps: [
      { prefix: '/api/mail', app: mailApp },
      { prefix: '/api/chat', app: chatApp },
    ],
  });
  const publicApp = createWebhookHubPublicApp(runtime);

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
} {
  const env = options.env ?? process.env;
  return {
    publicHost: options.publicHost ?? env.WEBHOOK_HUB_PUBLIC_HOST ?? DEFAULT_LISTEN_HOST,
    publicPort:
      options.publicPort ?? Number(env.WEBHOOK_HUB_PUBLIC_PORT ?? DEFAULT_PORTS.webhookHubPublic),
    adminHost: options.adminHost ?? env.WEBHOOK_HUB_ADMIN_HOST ?? DEFAULT_LISTEN_HOST,
    adminPort:
      options.adminPort ?? Number(env.WEBHOOK_HUB_ADMIN_PORT ?? DEFAULT_PORTS.webhookHubAdmin),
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
  endpoints: { publicHost: string; publicPort: number; adminHost: string; adminPort: number };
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
        fetch: (request) => {
          if (!publicFetchRef.current) throw new Error('Public app is not ready');
          return publicFetchRef.current(request);
        },
      });
    } catch (err) {
      try {
        publicServer = Bun.serve({
          ...previous,
          fetch: (request) => {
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
    (shutdown ??= Promise.all([publicServer?.stop(true), adminServer?.stop(true)])
      .then(() => undefined)
      .finally(() => stopComposed(composed)));
  const startupBind = composed.runtime.network.startupBind();
  try {
    publicServer = Bun.serve({
      hostname: startupBind.host,
      port: startupBind.port,
      fetch: (request) => composed.publicApp.fetch(request),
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
        fetch: (request) => composed.adminApp.fetch(request),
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
  await composed.runtime.mailQueue.stop();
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

  const adminUrl = `http://${adminServer.hostname ?? endpoints.adminHost}:${adminServer.port ?? endpoints.adminPort}`;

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

export async function runLauncher(
  argv: readonly string[] = process.argv.slice(2),
): Promise<ApplicationHandle | undefined> {
  const options = parseLauncherArgs(argv);
  if (options.showVersion) {
    console.log(`message-gateway v${APP_VERSION}`);
    return undefined;
  }
  const handle = await startApplication({ argv });
  handle.runtime.logger.info(
    'server',
    `Listening on public=${handle.publicUrl} admin=${handle.adminUrl}`,
    { logLevel: handle.runtime.logger.level },
  );
  const shutdown = () => {
    handle.runtime.logger.info('server', 'Received shutdown signal, draining connections');
    void handle.stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return handle;
}

if (import.meta.main) {
  void runLauncher().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
