import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import { createServiceLogger } from '../index';
import { appendLogChunk, rotateLogFileIfNeeded } from './log-files';
import { formatLogTimestamp } from './logger';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mg-logger-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('@mg/shared log governance', () => {
  it('formats log timestamps in the process local timezone with round-trippable ISO offset', () => {
    const sampleMs = Date.parse('2026-12-22T06:27:49.457Z');
    const date = new Date(sampleMs);
    const formatted = formatLogTimestamp(sampleMs);
    const pad = (value: number, width = 2): string => String(value).padStart(width, '0');
    const expectedPrefix =
      `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
      `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
    expect(formatted.startsWith(expectedPrefix)).toBe(true);
    expect(formatted).toMatch(/(?:Z|[+-]\d{2}:\d{2})$/);
    expect(Date.parse(formatted)).toBe(sampleMs);
  });

  it('aggregates repeated WARN/ERROR lines and flushes a repeat summary', () => {
    let clock = Date.parse('2026-12-10T08:00:00.000Z');
    const events: Array<{ level: string; line: string }> = [];
    const logger = createServiceLogger({
      service: 'webhook-hub',
      level: 'debug',
      now: () => clock,
      write: (line, level) => events.push({ level, line }),
      repeatWindowMs: 10_000,
      persist: false,
    });

    logger.error('poller', 'IMAP connection failed', { error: 'timeout' });
    logger.error('poller', 'IMAP connection failed', { error: 'timeout' });
    logger.error('poller', 'IMAP connection failed', { error: 'timeout' });
    expect(events).toHaveLength(1);

    logger.error('http', 'POST /internal/v1/events', { status: 500 });
    logger.error('poller', 'IMAP connection failed', { error: 'timeout' });
    logger.error('http', 'POST /internal/v1/events', { status: 500 });
    expect(events).toHaveLength(2);

    // After the window elapses the same error is emitted fresh and aggregated again.
    clock += 11_000;
    logger.error('poller', 'IMAP connection failed', { error: 'timeout' });
    logger.error('poller', 'IMAP connection failed', { error: 'timeout' });
    expect(events).toHaveLength(4);
    expect(events[2]?.line).toContain('repeated=3');
    expect(events[3]?.line).toContain('IMAP connection failed');

    logger.flush();
    expect(events).toHaveLength(6);
    expect(events[4]?.line).toContain('POST /internal/v1/events');
    expect(events[4]?.line).toContain('repeated=1');
    expect(events[5]?.line).toContain('repeated=1');
  });

  it('does not aggregate INFO/DEBUG or disable aggregation when repeatWindowMs is 0', () => {
    const lines: string[] = [];
    const logger = createServiceLogger({
      service: 'chat-gateway',
      level: 'debug',
      write: (line) => lines.push(line),
      repeatWindowMs: 0,
      persist: false,
    });

    logger.warn('http', 'GET /api/fail', { status: 401 });
    logger.warn('http', 'GET /api/fail', { status: 401 });
    logger.info('server', 'Listening');
    logger.info('server', 'Listening');

    expect(lines).toHaveLength(4);
  });

  it('persists main and rotating error log files while excluding INFO/DEBUG from errors', () => {
    const dir = createTempDir();
    const logger = createServiceLogger({
      service: 'chat-gateway',
      level: 'debug',
      now: () => Date.parse('2026-12-10T08:00:00.000Z'),
      write: () => {},
      repeatWindowMs: 0,
      persist: { dir, maxBytes: 260, maxFiles: 2 },
    });

    logger.info('server', 'Listening on :3200');
    logger.warn('http', 'GET /api/fail', { status: 401 });
    logger.error('worker', 'Delivery failed', { error: 'boom' });

    const mainFile = path.join(dir, 'chat-gateway.log');
    const errorFile = path.join(dir, 'chat-gateway.error.log');
    expect(readFileSync(mainFile, 'utf8')).toContain('Listening on :3200');
    const content = readFileSync(errorFile, 'utf8');
    expect(content).toContain('WARN');
    expect(content).toContain('ERROR');
    expect(content).not.toContain('Listening on :3200');

    for (let index = 0; index < 20; index += 1) {
      logger.error('worker', `Burst failure ${index}`, { error: 'x'.repeat(60) });
    }
    expect(existsSync(`${errorFile}.1`)).toBe(true);
    expect(existsSync(`${errorFile}.2`)).toBe(true);
    expect(existsSync(`${errorFile}.3`)).toBe(false);
    expect(existsSync(`${mainFile}.1`)).toBe(true);
    const rotated = readFileSync(`${errorFile}.1`, 'utf8');
    expect(rotated).toContain('ERROR');
  });

  it('rotates captured chunks and retains only the configured archive count', () => {
    const dir = createTempDir();
    const file = path.join(dir, 'svc.log');

    appendLogChunk(file, `${'a'.repeat(80)}\n`, { maxBytes: 100, maxFiles: 2 });
    appendLogChunk(file, `${'b'.repeat(80)}\n`, { maxBytes: 100, maxFiles: 2 });
    appendLogChunk(file, `${'c'.repeat(80)}\n`, { maxBytes: 100, maxFiles: 2 });
    appendLogChunk(file, `${'d'.repeat(80)}\n`, { maxBytes: 100, maxFiles: 2 });

    expect(readFileSync(file, 'utf8')).toContain('d'.repeat(80));
    expect(readFileSync(`${file}.1`, 'utf8')).toContain('c'.repeat(80));
    expect(readFileSync(`${file}.2`, 'utf8')).toContain('b'.repeat(80));
    expect(existsSync(`${file}.3`)).toBe(false);
    expect(rotateLogFileIfNeeded(file, { maxBytes: 1000, maxFiles: 2 })).toBe(false);
  });
});
