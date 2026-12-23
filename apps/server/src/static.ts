import path from 'node:path';
import { BASE_PATH_META_NAME, BASE_PATH_PLACEHOLDER, normalizeBasePath } from '@mg/shared';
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
const ROOT_ATTR_RE = /\b(src|href)="\/(?!\/)([^"]*)"/g;
const BASE_PATH_META_RE = new RegExp(
  `(<meta\\s+name="${BASE_PATH_META_NAME}"\\s+content=")${BASE_PATH_PLACEHOLDER}(")`,
);

let embeddedAssetsCache: Map<string, Blob> | undefined;
const rewrittenHtmlCache = new Map<string, string>();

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

/** Injects the runtime console `basePath` into `index.html` and prefixes root-relative asset URLs. */
export function rewriteIndexHtmlForBasePath(html: string, basePath: string): string {
  const normalizedBase = normalizeBasePath(basePath);
  const withMeta = html.replace(BASE_PATH_META_RE, `$1${normalizedBase}$2`);
  if (!normalizedBase) return withMeta;
  return withMeta.replace(ROOT_ATTR_RE, `$1="${normalizedBase}/$2"`);
}

async function renderIndexHtml(source: Blob, cacheKey: string, basePath: string): Promise<string> {
  const cached = rewrittenHtmlCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const rewritten = rewriteIndexHtmlForBasePath(await source.text(), basePath);
  rewrittenHtmlCache.set(cacheKey, rewritten);
  return rewritten;
}

function indexResponse(c: Context, html: string): Response {
  return new Response(c.req.method === 'HEAD' ? null : html, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

async function serveEmbeddedSpaAsset(
  c: Context,
  serviceDirName: string,
  basePath: string,
): Promise<Response> {
  const reqPath = new URL(c.req.url).pathname;
  const assets = getEmbeddedAssets();
  const rel = resolveSafeRelativePath(reqPath);
  if (rel !== null && rel !== 'index.html') {
    const embedded = assets.get(`${serviceDirName}/${rel}`);
    if (embedded !== undefined) {
      return new Response(c.req.method === 'HEAD' ? null : embedded, {
        headers: { 'content-type': resolveContentType(rel) },
      });
    }
  }

  const lastSegment = reqPath.split('/').at(-1) ?? '';
  if (rel !== 'index.html' && lastSegment.includes('.')) {
    return c.json({ ok: false, error: 'Asset not found' }, 404);
  }

  const indexBlob = assets.get(`${serviceDirName}/index.html`);
  if (indexBlob === undefined) {
    return c.json({ ok: false, error: 'Web UI bundle not built yet' }, 404);
  }
  const html = await renderIndexHtml(
    indexBlob,
    `${EMBEDDED_DIST_PREFIX}${serviceDirName}\0${basePath}`,
    basePath,
  );
  return indexResponse(c, html);
}

export interface ServeSpaAssetOptions {
  basePath?: string;
}

/**
 * Serves built SPA static files from root `out/dist/<service>` (or embedded `--asset` files in standalone binaries).
 */
export async function serveSpaAsset(
  c: Context,
  rootDir: string,
  options?: ServeSpaAssetOptions,
): Promise<Response> {
  const basePath = normalizeBasePath(options?.basePath);
  if (rootDir.startsWith(EMBEDDED_DIST_PREFIX)) {
    return serveEmbeddedSpaAsset(c, rootDir.slice(EMBEDDED_DIST_PREFIX.length), basePath);
  }
  const reqPath = new URL(c.req.url).pathname;
  const rel = resolveSafeRelativePath(reqPath);
  if (rel !== null && rel !== 'index.html') {
    const candidate = path.join(rootDir, rel);
    const file = Bun.file(candidate);
    if (await file.exists()) {
      return new Response(c.req.method === 'HEAD' ? null : file, {
        headers: { 'content-type': resolveContentType(candidate) },
      });
    }
  }

  const lastSegment = reqPath.split('/').at(-1) ?? '';
  if (rel !== 'index.html' && lastSegment.includes('.')) {
    return c.json({ ok: false, error: 'Asset not found' }, 404);
  }

  const indexPath = path.join(rootDir, 'index.html');
  const indexFile = Bun.file(indexPath);
  if (!(await indexFile.exists())) {
    return c.json({ ok: false, error: 'Web UI bundle not built yet' }, 404);
  }
  const html = await renderIndexHtml(
    indexFile,
    `${indexPath}\0${basePath}\0${indexFile.size}\0${indexFile.lastModified}`,
    basePath,
  );
  return indexResponse(c, html);
}
