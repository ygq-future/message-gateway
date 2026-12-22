import path from 'node:path';
import type { Context } from 'hono';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function resolveContentType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return CONTENT_TYPES[ext] ?? 'application/octet-stream';
}

const EMBEDDED_DIST_PREFIX = 'embedded:';

let embeddedAssetsCache: Map<string, Blob> | undefined;

function getEmbeddedAssets(): Map<string, Blob> {
  if (embeddedAssetsCache) return embeddedAssetsCache;
  const map = new Map<string, Blob>();
  if (Bun.isStandaloneExecutable) {
    for (const candidate of Bun.embeddedFiles) {
      const rawName = (candidate as Blob & { name?: string }).name ?? '';
      const normalized = rawName.replaceAll('\\', '/').replace(/^\.?\//, '');
      if (normalized.length > 0) map.set(normalized, candidate);
    }
  }
  embeddedAssetsCache = map;
  return map;
}

function resolveSafeRelativePath(pathname: string): string | null {
  const trimmed = pathname.replace(/^\/+/, '');
  const normalized = path.posix.normalize(`/${trimmed}`);
  if (normalized.includes('..') || normalized.includes('\\')) return null;
  const rel = normalized.replace(/^\/+/, '');
  return rel || 'index.html';
}

export function resolveDistRoot(serviceDirName: string): string {
  if (Bun.isStandaloneExecutable) {
    return `${EMBEDDED_DIST_PREFIX}${serviceDirName}`;
  }
  const explicitDir = process.env['MG_CONSOLE_DIST_DIR']?.trim();
  if (explicitDir && explicitDir.length > 0) {
    return explicitDir;
  }
  return path.resolve(import.meta.dir, '../../../out/dist', serviceDirName);
}

function serveEmbeddedSpaAsset(c: Context, serviceDirName: string): Response {
  const reqPath = new URL(c.req.url).pathname;
  const assets = getEmbeddedAssets();
  const rel = resolveSafeRelativePath(reqPath);
  if (rel !== null) {
    const embedded = assets.get(`${serviceDirName}/${rel}`);
    if (embedded !== undefined) {
      return new Response(c.req.method === 'HEAD' ? null : embedded, {
        headers: { 'content-type': resolveContentType(rel) },
      });
    }
  }

  const lastSegment = reqPath.split('/').at(-1) ?? '';
  if (lastSegment.includes('.')) {
    return c.json({ ok: false, error: 'Asset not found' }, 404);
  }

  const indexBlob = assets.get(`${serviceDirName}/index.html`);
  if (indexBlob === undefined) {
    return c.json({ ok: false, error: 'Web UI bundle not built yet' }, 404);
  }
  return new Response(c.req.method === 'HEAD' ? null : indexBlob, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

/**
 * Serves built SPA static files from root `out/dist/<service>` (or embedded `--asset` files in standalone binaries).
 */
export async function serveSpaAsset(c: Context, rootDir: string): Promise<Response> {
  if (rootDir.startsWith(EMBEDDED_DIST_PREFIX)) {
    return serveEmbeddedSpaAsset(c, rootDir.slice(EMBEDDED_DIST_PREFIX.length));
  }
  const reqPath = new URL(c.req.url).pathname;
  const rel = resolveSafeRelativePath(reqPath);
  if (rel !== null) {
    const candidate = path.join(rootDir, rel);
    const file = Bun.file(candidate);
    if (await file.exists()) {
      return new Response(c.req.method === 'HEAD' ? null : file, {
        headers: { 'content-type': resolveContentType(candidate) },
      });
    }
  }

  const lastSegment = reqPath.split('/').at(-1) ?? '';
  if (lastSegment.includes('.')) {
    return c.json({ ok: false, error: 'Asset not found' }, 404);
  }

  const indexFile = Bun.file(path.join(rootDir, 'index.html'));
  if (!(await indexFile.exists())) {
    return c.json({ ok: false, error: 'Web UI bundle not built yet' }, 404);
  }
  return new Response(c.req.method === 'HEAD' ? null : indexFile, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}
