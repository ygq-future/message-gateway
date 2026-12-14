#!/usr/bin/env bun
import { pathToFileURL } from 'node:url';

/**
 * Restartable backend host for `scripts/dev.mjs`. Each worker instance owns a fresh module
 * registry, so terminating and respawning it reloads the whole server graph without touching the
 * Vite server (and its HMR WebSocket) in the parent thread.
 */
let backend;
let fetchHandler;
const controllers = new Map();

self.onmessage = (event) => {
  void dispatch(event.data);
};

async function dispatch(message) {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'start') return start(message);
  if (message.type === 'request') return handleRequest(message);
  if (message.type === 'cancel') {
    controllers.get(message.id)?.abort();
    controllers.delete(message.id);
    return;
  }
  if (message.type === 'shutdown') return shutdown();
}

async function start(message) {
  try {
    const module = await import(pathToFileURL(message.entry).href);
    if (message.service === 'mail-collector') {
      backend = module.createMailCollectorBackend();
    } else if (message.service === 'chat-gateway') {
      backend = module.createChatGatewayBackend();
    } else if (message.service === 'webhook-hub') {
      backend = module.startWebhookHubDevBackend();
    } else {
      throw new Error(`Unknown dev service "${message.service}"`);
    }
    fetchHandler = backend.fetch;
    self.postMessage({
      type: 'ready',
      service: message.service,
      publicPort: backend.publicServer?.port,
    });
  } catch (error) {
    self.postMessage({ type: 'fatal', message: errorMessage(error) });
    throw error;
  }
}

async function handleRequest(message) {
  const { id, url, method, headers, body } = message;
  if (!fetchHandler) {
    self.postMessage({ type: 'error', id, message: 'Backend is not ready' });
    return;
  }
  const controller = new AbortController();
  controllers.set(id, controller);
  try {
    const init = { method, headers, signal: controller.signal };
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') init.body = body;
    const response = await fetchHandler(new Request(url, init));

    const responseHeaders = [];
    response.headers.forEach((value, name) => {
      if (name.toLowerCase() !== 'set-cookie') responseHeaders.push([name, value]);
    });
    const cookies =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : [response.headers.get('set-cookie')].filter(Boolean);
    for (const cookie of cookies) responseHeaders.push(['set-cookie', cookie]);
    self.postMessage({
      type: 'response',
      id,
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });

    if (response.body && method !== 'HEAD' && response.status !== 204 && response.status !== 304) {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          self.postMessage({ type: 'chunk', id, chunk: value });
        }
      }
    }
    self.postMessage({ type: 'end', id });
  } catch (error) {
    self.postMessage({ type: 'error', id, message: errorMessage(error) });
  } finally {
    controllers.delete(id);
  }
}

async function shutdown() {
  try {
    if (backend) await backend.stop();
  } catch (error) {
    console.error(`[dev-backend] shutdown failed: ${errorMessage(error)}`);
  } finally {
    backend = undefined;
    fetchHandler = undefined;
    self.postMessage({ type: 'stopped' });
    self.close();
  }
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
