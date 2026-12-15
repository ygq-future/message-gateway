import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

export const DEFAULT_LOG_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_LOG_MAX_FILES = 3;

export interface LogRotationOptions {
  /** Rotate before a write would push the file past this many bytes. */
  maxBytes?: number;
  /** Rotated archives kept per file (`<file>.1` … `<file>.<maxFiles>`). */
  maxFiles?: number;
}

export interface ResolvedLogRotation {
  maxBytes: number;
  maxFiles: number;
}

function positiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Resolves rotation limits from `MG_LOG_MAX_BYTES` / `MG_LOG_MAX_FILES`. */
export function resolveLogRotationFromEnv(
  env: Record<string, string | undefined> = Bun.env,
): ResolvedLogRotation {
  return {
    maxBytes: positiveInt(env.MG_LOG_MAX_BYTES, DEFAULT_LOG_MAX_BYTES),
    maxFiles: positiveInt(env.MG_LOG_MAX_FILES, DEFAULT_LOG_MAX_FILES),
  };
}

function shiftLogArchives(filePath: string, maxFiles: number): boolean {
  const keep = Math.max(1, maxFiles);
  rmSync(`${filePath}.${keep}`, { force: true });
  for (let index = keep - 1; index >= 1; index -= 1) {
    const from = `${filePath}.${index}`;
    if (!existsSync(from)) continue;
    const to = `${filePath}.${index + 1}`;
    rmSync(to, { force: true });
    renameSync(from, to);
  }
  const first = `${filePath}.1`;
  rmSync(first, { force: true });
  renameSync(filePath, first);
  return true;
}

/**
 * Rotates `filePath` into numbered archives when it has reached `maxBytes`.
 * Archives beyond `maxFiles` are discarded so disk usage stays bounded.
 */
export function rotateLogFileIfNeeded(filePath: string, options: LogRotationOptions = {}): boolean {
  const maxBytes = options.maxBytes ?? DEFAULT_LOG_MAX_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_LOG_MAX_FILES;
  const size = statSync(filePath, { throwIfNoEntry: false })?.size ?? 0;
  if (size < maxBytes) return false;
  return shiftLogArchives(filePath, maxFiles);
}

/** Rotate before appending so both the primary and error logs follow the same limit. */
export function appendLogChunk(
  filePath: string,
  chunk: string,
  options: LogRotationOptions = {},
): void {
  if (chunk.length === 0) return;
  const maxBytes = options.maxBytes ?? DEFAULT_LOG_MAX_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_LOG_MAX_FILES;
  const bytes = Buffer.byteLength(chunk, 'utf8');
  const existing = statSync(filePath, { throwIfNoEntry: false });
  if (!existing) mkdirSync(path.dirname(filePath), { recursive: true });
  else if (existing.size > 0 && existing.size + bytes > maxBytes)
    shiftLogArchives(filePath, maxFiles);
  appendFileSync(filePath, chunk, 'utf8');
}
