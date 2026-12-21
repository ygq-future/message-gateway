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

function resolveSafeAssetPath(rootDir: string, pathname: string): string | null {
  const trimmed = pathname.replace(/^\/+/, '');
  const normalized = path.posix.normalize(`/${trimmed}`);
  if (normalized.includes('..') || normalized.includes('\\')) return null;
  const rel = normalized.replace(/^\/+/, '');
  return path.join(rootDir, rel || 'index.html');
}

export function resolveDistRoot(serviceDirName: string): string {
  if (Bun.isStandaloneExecutable) {
    return path.join(import.meta.dir, 'dist', serviceDirName);
  }
  return path.resolve(import.meta.dir, '../../../../out/dist', serviceDirName);
}

/**
 * Serves built SPA static files from root `out/dist/<service>` (or embedded `--asset` dir in standalone binaries).
 */
export async function serveSpaAsset(c: Context, rootDir: string): Promise<Response> {
  const reqPath = new URL(c.req.url).pathname;
  const candidate = resolveSafeAssetPath(rootDir, reqPath);
  if (candidate) {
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
