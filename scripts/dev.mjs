#!/usr/bin/env bun
import { DEFAULT_LISTEN_HOST, DEFAULT_PORTS } from '../packages/shared/src/defaults.ts';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';

/**
 * Development entry for one console. Vite owns the console port and its HMR WebSocket, while the
 * Bun backend runs in a restartable worker so API changes never interrupt the HMR connection.
 * Everything runs in one process and uses no ports beyond the console port (plus the Hub public
 * ingress on :3000).
 */
const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const WORKER_URL = new URL('./dev-worker.mjs', import.meta.url);
const BACKEND_PATH = /^\/(?:api|internal)(?:\/|$)/;
const RESTART_EXTENSION = /\.(?:ts|tsx|js|mjs|json|sql)$/;
const TEST_FILE = /\.test\.(?:ts|tsx|js|mjs)$/;
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const SERVICES = {
  'mail-collector': {
    entry: 'apps/mail-collector/src/server/index.ts',
    viteConfig: 'apps/mail-collector/vite.config.ts',
    hostEnv: 'MAIL_COLLECTOR_HOST',
    defaultHost: DEFAULT_LISTEN_HOST,
    portEnv: 'MAIL_COLLECTOR_PORT',
    defaultPort: DEFAULT_PORTS.mailCollector,
    webDir: 'apps/mail-collector/src/web',
    watch: ['apps/mail-collector/src', 'packages/shared/src'],
  },
  'webhook-hub': {
    entry: 'apps/webhook-hub/src/server/index.ts',
    viteConfig: 'apps/webhook-hub/vite.config.ts',
    hostEnv: 'WEBHOOK_HUB_ADMIN_HOST',
    defaultHost: DEFAULT_LISTEN_HOST,
    portEnv: 'WEBHOOK_HUB_ADMIN_PORT',
    defaultPort: DEFAULT_PORTS.webhookHubAdmin,
    webDir: 'apps/webhook-hub/src/web',
    watch: ['apps/webhook-hub/src', 'packages/shared/src'],
  },
  'chat-gateway': {
    entry: 'apps/chat-gateway/src/server/index.ts',
    viteConfig: 'apps/chat-gateway/vite.config.ts',
    hostEnv: 'CHAT_GATEWAY_HOST',
    defaultHost: DEFAULT_LISTEN_HOST,
    portEnv: 'CHAT_GATEWAY_PORT',
    defaultPort: DEFAULT_PORTS.chatGateway,
    webDir: 'apps/chat-gateway/src/web',
    watch: ['apps/chat-gateway/src', 'packages/shared/src'],
  },
};

const serviceName = process.argv[2];
const service = SERVICES[serviceName];
if (!service) {
  console.error(
    `[dev] Unknown service "${serviceName ?? ''}". Available: ${Object.keys(SERVICES).join(', ')}`,
  );
  process.exit(2);
}

const host = process.env[service.hostEnv] ?? service.defaultHost;
const port = Number(process.env[service.portEnv] ?? service.defaultPort);
const connectHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
const urlHost = connectHost.includes(':') ? `[${connectHost}]` : connectHost;
const log = (message) => console.log(`[dev] ${serviceName}: ${message}`);

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isBackendPath(rawUrl) {
  try {
    return BACKEND_PATH.test(new URL(rawUrl ?? '/', 'http://dev.local').pathname);
  } catch {
    return false;
  }
}

function asBuffer(value) {
  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  return Buffer.from(value ?? '');
}

function readRequestBody(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(chunks.length > 0 ? Buffer.concat(chunks) : undefined));
    req.on('error', reject);
  });
}

function writeJson(res, status, body) {
  if (res.writableEnded || res.destroyed) return;
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

function applyResponseHeaders(res, status, statusText, headers) {
  res.statusCode = status;
  if (statusText) {
    try {
      res.statusMessage = statusText;
    } catch {
      // Node rejects invalid status text; the status code is authoritative.
    }
  }
  const cookies = [];
  for (const [rawName, value] of headers) {
    const name = rawName.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(name)) continue;
    if (name === 'set-cookie') {
      cookies.push(value);
      continue;
    }
    const existing = res.getHeader(name);
    if (existing === undefined) {
      res.setHeader(name, value);
    } else {
      res.setHeader(
        name,
        `${Array.isArray(existing) ? existing.join(', ') : String(existing)}, ${value}`,
      );
    }
  }
  if (cookies.length > 0) res.setHeader('set-cookie', cookies);
}

class DevBackend {
  constructor() {
    this.worker = undefined;
    this.pending = new Map();
    this.nextId = 1;
    this.readyPromise = undefined;
    this.readyTimer = undefined;
    this.readyResolve = undefined;
    this.readyReject = undefined;
    this.stoppedResolve = undefined;
    this.stoppingWorker = undefined;
    this.restarting = false;
    this.restartQueued = false;
    this.stopping = false;
  }

  spawn() {
    const worker = new Worker(WORKER_URL, { type: 'module' });
    this.worker = worker;
    const ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.readyTimer = setTimeout(() => {
      this.readyReject?.(new Error('backend start timed out after 30s'));
    }, 30_000);

    worker.onmessage = (event) => {
      if (event.data?.type === 'stopped') {
        if (this.stoppingWorker !== worker) return;
        this.stoppingWorker = undefined;
        this.stoppedResolve?.();
        this.stoppedResolve = undefined;
        return;
      }
      if (this.worker === worker) this.handleWorkerMessage(event.data);
    };
    worker.onerror = (event) => {
      if (this.worker !== worker) return;
      const error =
        event?.error instanceof Error
          ? event.error
          : new Error(event?.message ?? 'backend worker failed');
      this.handleWorkerFailure(error);
    };
    worker.postMessage({
      type: 'start',
      service: serviceName,
      entry: path.join(ROOT_DIR, service.entry),
    });
    return ready;
  }

  handleWorkerMessage(message) {
    if (!message || typeof message !== 'object') return;
    switch (message.type) {
      case 'ready': {
        clearTimeout(this.readyTimer);
        this.readyTimer = undefined;
        this.readyResolve?.();
        this.readyResolve = undefined;
        this.readyReject = undefined;
        log(
          message.publicPort
            ? `backend ready (public http://${urlHost}:${message.publicPort})`
            : 'backend ready',
        );
        return;
      }
      case 'fatal': {
        this.handleWorkerFailure(new Error(message.message ?? 'backend failed to start'));
        return;
      }
      case 'response': {
        const pending = this.pending.get(message.id);
        if (!pending || pending.started) return;
        pending.started = true;
        applyResponseHeaders(
          pending.res,
          message.status,
          message.statusText,
          message.headers ?? [],
        );
        pending.res.flushHeaders?.();
        return;
      }
      case 'chunk': {
        const pending = this.pending.get(message.id);
        if (!pending?.started || pending.res.writableEnded || pending.res.destroyed) return;
        pending.res.write(asBuffer(message.chunk));
        return;
      }
      case 'end': {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (!pending.res.writableEnded) pending.res.end();
        return;
      }
      case 'error': {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        const error = new Error(message.message ?? 'backend request failed');
        if (!pending.started) {
          writeJson(pending.res, 502, { ok: false, error: 'Backend request failed' });
        } else {
          pending.res.destroy(error);
        }
        log(`request failed: ${error.message}`);
        return;
      }
      default:
    }
  }

  handleWorkerFailure(error) {
    log(`backend failure: ${error.message}`);
    clearTimeout(this.readyTimer);
    this.readyTimer = undefined;
    this.readyReject?.(error);
    this.readyResolve = undefined;
    this.readyReject = undefined;
    this.failPending(error);
  }

  failPending(error) {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      if (!pending.started) {
        writeJson(pending.res, 502, { ok: false, error: 'Backend unavailable' });
      } else if (!pending.res.writableEnded) {
        pending.res.destroy(error);
      }
    }
  }

  async handleNodeRequest(req, res) {
    let id;
    try {
      await this.readyPromise;
      const body = await readRequestBody(req);
      const worker = this.worker;
      if (!worker || this.stopping) {
        writeJson(res, 503, { ok: false, error: 'Backend restarting' });
        return;
      }

      id = this.nextId;
      this.nextId += 1;
      const headers = [];
      for (const [name, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        headers.push([name, Array.isArray(value) ? value.join(', ') : value]);
      }
      const authority = req.headers.host ?? `${urlHost}:${port}`;
      const url = `http://${authority}${req.url ?? '/'}`;
      const pending = { res, started: false };
      this.pending.set(id, pending);
      res.once('close', () => {
        if (!this.pending.delete(id)) return;
        try {
          worker.postMessage({ type: 'cancel', id });
        } catch {
          // worker already gone
        }
      });

      worker.postMessage({
        type: 'request',
        id,
        url,
        method: req.method ?? 'GET',
        headers,
        body,
      });
    } catch (error) {
      const pending = id !== undefined ? this.pending.get(id) : undefined;
      if (id !== undefined) this.pending.delete(id);
      if (!pending || !pending.started) {
        writeJson(res, 503, { ok: false, error: 'Backend unavailable' });
      }
      log(`request rejected: ${errorMessage(error)}`);
    }
  }

  async restart(reason) {
    if (this.stopping) return;
    if (this.restarting) {
      this.restartQueued = true;
      return;
    }
    this.restarting = true;
    try {
      log(`restarting backend (${reason})`);
      const transition = (async () => {
        let lastError;
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          if (this.stopping) throw new Error('dev server is shutting down');
          await this.stopWorker();
          try {
            await this.spawn();
            return;
          } catch (error) {
            lastError = error;
            if (attempt < 3 && !this.stopping) {
              log(`backend start failed (attempt ${attempt}/3): ${errorMessage(error)}; retrying`);
              await sleep(300);
            }
          }
        }
        throw lastError;
      })();
      this.readyPromise = transition;
      await transition;
    } catch (error) {
      log(`backend restart failed: ${errorMessage(error)}`);
    } finally {
      this.restarting = false;
      if (this.restartQueued && !this.stopping) {
        this.restartQueued = false;
        void this.restart('queued change');
      }
    }
  }

  async stopWorker() {
    const worker = this.worker;
    this.worker = undefined;
    this.readyReject?.(new Error('Backend restarting'));
    this.readyResolve = undefined;
    this.readyReject = undefined;
    clearTimeout(this.readyTimer);
    this.readyTimer = undefined;
    this.failPending(new Error('Backend restarting'));
    if (!worker) return;

    const stopped = new Promise((resolve) => {
      this.stoppedResolve = resolve;
    });
    this.stoppingWorker = worker;
    try {
      worker.postMessage({ type: 'shutdown' });
    } catch {
      // already exited
    }
    await Promise.race([stopped, sleep(3000)]);
    this.stoppedResolve = undefined;
    if (this.stoppingWorker === worker) this.stoppingWorker = undefined;
    try {
      await worker.terminate();
    } catch {
      // already exited
    }
  }

  async stop() {
    this.stopping = true;
    this.restartQueued = false;
    await this.stopWorker();
  }
}

function shouldRestart(file) {
  const normalized = file.replaceAll('\\', '/');
  if (!RESTART_EXTENSION.test(normalized) || TEST_FILE.test(normalized)) return false;
  if (normalized.includes('/node_modules/') || normalized.includes('/out/')) return false;
  if (normalized.includes(`/${service.webDir.replaceAll('\\', '/')}/`)) return false;
  return service.watch.some((entry) =>
    normalized.startsWith(`${path.resolve(ROOT_DIR, entry).replaceAll('\\', '/')}/`),
  );
}

const backend = new DevBackend();
const cacheDir = path.join(
  ROOT_DIR,
  'out',
  'dev',
  'vite-cache',
  `${serviceName}-${host.replaceAll(/[^a-zA-Z0-9.-]/g, '_')}-${port}`,
);
mkdirSync(cacheDir, { recursive: true });

let vite;
try {
  // Vite re-runs configureServer on config reload. The backend belongs to this process.
  backend.readyPromise = backend.spawn();
  await backend.readyPromise;
  vite = await createServer({
    configFile: path.join(ROOT_DIR, service.viteConfig),
    cacheDir,
    server: { host, port, strictPort: true },
    plugins: [
      {
        name: 'mg-dev-backend',
        configureServer(server) {
          const watchPaths = service.watch.map((entry) => path.join(ROOT_DIR, entry));
          server.watcher.add(watchPaths);
          let debounce;
          server.watcher.on('all', (event, file) => {
            if (event !== 'add' && event !== 'change' && event !== 'unlink') return;
            if (!shouldRestart(file)) return;
            clearTimeout(debounce);
            debounce = setTimeout(() => {
              debounce = undefined;
              void backend.restart(path.relative(ROOT_DIR, file));
            }, 120);
          });

          server.middlewares.use((req, res, next) => {
            if (!isBackendPath(req.url)) return next();
            void backend.handleNodeRequest(req, res);
          });
        },
      },
    ],
  });
  await vite.listen();
  log(`http://${urlHost}:${port}/  (HMR on the console port; API handled in-process)`);
} catch (error) {
  console.error(`[dev] ${serviceName} failed to start: ${errorMessage(error)}`);
  await backend.stop();
  if (vite) await vite.close();
  process.exit(1);
}

let closing = false;
async function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  try {
    await vite.close();
  } catch (error) {
    console.error(`[dev] ${serviceName} failed to close Vite: ${errorMessage(error)}`);
  } finally {
    await backend.stop();
    process.exit(code);
  }
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
