import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'bun:test';
import { healthPayloadSchema } from '@mg/shared';
import { Hono } from 'hono';
import { createWebhookHubAdminApp } from '../src/hub-app';
import { rewriteIndexHtmlForBasePath } from '../src/static';
import { createTestAdminApp, createTestPublicApp, createTestRuntime } from './testing';

describe('webhook-hub dual-port isolation', () => {
  it('public :3000 exposes only /health and /hooks/:sourceKey', async () => {
    const runtime = createTestRuntime();
    try {
      const publicApp = createTestPublicApp(runtime);

      const healthRes = await publicApp.request('/health');
      expect(healthRes.status).toBe(200);
      const body = healthPayloadSchema.parse(await healthRes.json());
      expect(body.service).toBe('webhook-hub-public');

      for (const path of ['/api/health', '/api/sources', '/internal/v1/events', '/']) {
        const res = await publicApp.request(path, {
          method: path === '/internal/v1/events' ? 'POST' : 'GET',
        });
        expect(res.status).toBe(404);
      }

      const unknownHookRes = await publicApp.request('/hooks/not-found', { method: 'POST' });
      expect(unknownHookRes.status).toBe(404);
    } finally {
      runtime.close();
    }
  });

  it('admin :3001 exposes /api/health but requires session or bearer auth elsewhere', async () => {
    const runtime = createTestRuntime();
    try {
      const adminApp = createTestAdminApp(runtime);

      const healthRes = await adminApp.request('/api/health');
      expect(healthRes.status).toBe(200);
      const body = healthPayloadSchema.parse(await healthRes.json());
      expect(body.service).toBe('webhook-hub');

      const sourcesRes = await adminApp.request('/api/sources');
      expect(sourcesRes.status).toBe(401);

      const internalRes = await adminApp.request('/internal/v1/events', { method: 'POST' });
      expect(internalRes.status).toBe(404);
    } finally {
      runtime.close();
    }
  });
});

describe('webhook-hub custom console base path', () => {
  it('rewrites index.html meta and root-relative asset attributes without touching anchors or protocol-relative URLs', () => {
    const raw = [
      '<!doctype html><html><head>',
      '<meta name="mg-base-path" content="__MG_BASE_PATH__" />',
      '<link rel="icon" type="image/svg+xml" href="/favicon.svg" />',
      '<script src="/theme-init.js"></script>',
      '<script type="module" src="/assets/index-abc.js"></script>',
      '<link rel="stylesheet" href="/assets/index-def.css" />',
      '<script src="//cdn.example.com/lib.js"></script>',
      '</head><body><a href="#main-content">Skip</a></body></html>',
    ].join('');

    const rootHtml = rewriteIndexHtmlForBasePath(raw, '');
    expect(rootHtml).toContain('content=""');
    expect(rootHtml).toContain('href="/favicon.svg"');
    expect(rootHtml).toContain('src="/assets/index-abc.js"');

    const prefixed = rewriteIndexHtmlForBasePath(raw, '/console/');
    expect(prefixed).toContain('content="/console"');
    expect(prefixed).toContain('href="/console/favicon.svg"');
    expect(prefixed).toContain('src="/console/theme-init.js"');
    expect(prefixed).toContain('src="/console/assets/index-abc.js"');
    expect(prefixed).toContain('href="/console/assets/index-def.css"');
    expect(prefixed).toContain('src="//cdn.example.com/lib.js"');
    expect(prefixed).toContain('href="#main-content"');
  });

  it('mounts admin UI, APIs, module apps, SSE, and scoped cookies strictly under basePath', async () => {
    const distRoot = mkdtempSync(path.join(tmpdir(), 'mg-console-dist-'));
    mkdirSync(path.join(distRoot, 'assets'), { recursive: true });
    writeFileSync(
      path.join(distRoot, 'index.html'),
      '<!doctype html><html><head><meta name="mg-base-path" content="__MG_BASE_PATH__" /><link rel="icon" href="/favicon.svg" /><script src="/theme-init.js"></script><script type="module" src="/assets/app.js"></script></head><body><div id="root"></div></body></html>',
    );
    writeFileSync(path.join(distRoot, 'assets', 'app.js'), 'console.log("ok");');

    const mailApp = new Hono();
    mailApp.get('/api/ping', (c) => c.json({ ok: true, module: 'mail' }));

    const runtime = createTestRuntime();
    try {
      const adminApp = createWebhookHubAdminApp(runtime, {
        distRoot,
        basePath: '/console/',
        moduleApps: [{ prefix: '/api/mail', app: mailApp }],
      });

      const rootRedirect = await adminApp.request('/');
      expect(rootRedirect.status).toBe(302);
      expect(rootRedirect.headers.get('location')).toBe('/console/');

      for (const outsidePath of ['/api/health', '/sources', '/console2', '/console2/api/health']) {
        const res = await adminApp.request(outsidePath);
        expect(res.status).toBe(404);
      }

      const healthRes = await adminApp.request('/console/api/health');
      expect(healthRes.status).toBe(200);
      expect(healthPayloadSchema.parse(await healthRes.json()).service).toBe('webhook-hub');

      for (const spaPath of ['/console', '/console/', '/console/settings/network']) {
        const res = await adminApp.request(spaPath);
        expect(res.status).toBe(200);
        const html = await res.text();
        expect(html).toContain('content="/console"');
        expect(html).toContain('href="/console/favicon.svg"');
        expect(html).toContain('src="/console/theme-init.js"');
        expect(html).toContain('src="/console/assets/app.js"');
      }

      const assetRes = await adminApp.request('/console/assets/app.js');
      expect(assetRes.status).toBe(200);
      expect(await assetRes.text()).toContain('console.log("ok")');

      const loginRes = await adminApp.request('/console/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'password' }),
      });
      expect(loginRes.status).toBe(200);
      const setCookies = loginRes.headers.getSetCookie();
      expect(setCookies.length).toBeGreaterThan(0);
      for (const cookie of setCookies) {
        expect(cookie).toContain('Path=/console');
      }
      const sessionPair = setCookies
        .find((header) => header.startsWith('mg_session_webhook-hub='))
        ?.split(';')[0];
      expect(sessionPair).toBeDefined();

      const mailRes = await adminApp.request('/console/api/mail/ping', {
        headers: { cookie: sessionPair ?? '' },
      });
      expect(mailRes.status).toBe(200);
      expect(await mailRes.json()).toEqual({ ok: true, module: 'mail' });

      const controller = new AbortController();
      const eventsRes = await adminApp.request('/console/api/events', {
        headers: { cookie: sessionPair ?? '' },
        signal: controller.signal,
      });
      expect(eventsRes.status).toBe(200);
      expect(eventsRes.headers.get('content-type')).toContain('text/event-stream');
      controller.abort();

      const logoutRes = await adminApp.request('/console/api/auth/logout', {
        method: 'POST',
        headers: { cookie: sessionPair ?? '' },
      });
      expect(logoutRes.status).toBe(200);
      for (const cookie of logoutRes.headers.getSetCookie()) {
        expect(cookie).toContain('Path=/console');
      }
    } finally {
      runtime.close();
      rmSync(distRoot, { recursive: true, force: true });
    }
  });
});
