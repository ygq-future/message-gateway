import { describe, expect, it } from 'bun:test';
import { defaultGuardSettings } from '@mg/shared/contracts';
import { normalizeGuardRemoteUrl, type GuardSettings } from '@mg/shared/contracts';
import type { GuardFetch } from '../../../src/redaction/astrlink-guard/download';
import type { GuardModelSource } from '../../../src/redaction/astrlink-guard/contracts';
import { GuardManager } from '../../../src/redaction/astrlink-guard/manager';
import {
  detectRemoteGuard,
  mapRemoteGuardLabel,
  probeRemoteGuard,
} from '../../../src/redaction/astrlink-guard/remote';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function emptySource(): GuardModelSource {
  return {
    totalBytes: 38_000_000,
    isInstalled: () => false,
    read: () => Promise.reject(new Error('local weights must not be read in remote mode')),
    install: () => Promise.reject(new Error('not used')),
    download: () => Promise.reject(new Error('not used')),
    remove: () => Promise.resolve(),
  };
}

describe('Remote AstrLink Guard client & lifecycle', () => {
  it('normalizes remote base URLs and rejects invalid schemes or query/credentials', () => {
    expect(normalizeGuardRemoteUrl('http://100.89.187.0:18081/')).toBe('http://100.89.187.0:18081');
    expect(normalizeGuardRemoteUrl('http://100.89.187.0:18081/detect')).toBe(
      'http://100.89.187.0:18081',
    );
    expect(normalizeGuardRemoteUrl('https://guard.internal/prefix/health/')).toBe(
      'https://guard.internal/prefix',
    );
    expect(normalizeGuardRemoteUrl('ftp://100.89.187.0:18081')).toBeNull();
    expect(normalizeGuardRemoteUrl('http://user:pass@100.89.187.0:18081')).toBeNull();
    expect(normalizeGuardRemoteUrl('http://100.89.187.0:18081?token=1')).toBeNull();
    expect(normalizeGuardRemoteUrl('')).toBeNull();
  });

  it('maps remote entity labels (BIO-stripped, AstrLink Guard, and standard aliases)', () => {
    expect(mapRemoteGuardLabel('private_person')).toBe('NAME');
    expect(mapRemoteGuardLabel('B-common_secret')).toBe('SECRET');
    expect(mapRemoteGuardLabel('API_KEY')).toBe('SECRET');
    expect(mapRemoteGuardLabel('SECRET')).toBe('SECRET');
    expect(mapRemoteGuardLabel('EMAIL')).toBe('EMAIL');
    expect(mapRemoteGuardLabel('unknown_tag')).toBe('CUSTOM');
  });

  it('probes GET /health then POST /detect without Authorization header', async () => {
    const calls: Array<{ url: string; method: string; auth: string | null }> = [];
    const fetchImpl: GuardFetch = (url, init) => {
      const headers = new Headers(init?.headers);
      calls.push({ url, method: init?.method ?? 'GET', auth: headers.get('authorization') });
      if (url.endsWith('/health')) {
        return Promise.resolve(
          jsonResponse({ status: 'ok', model: 'QuantumNous/astrlink-guard', variant: 'int8' }),
        );
      }
      if (url.endsWith('/detect')) {
        return Promise.resolve(jsonResponse({ spans: [] }));
      }
      return Promise.resolve(jsonResponse({ error: 'not found' }, 404));
    };

    const result = await probeRemoteGuard('http://100.89.187.0:18081', { fetchImpl });
    expect(result).toMatchObject({
      available: true,
      url: 'http://100.89.187.0:18081',
      model: 'QuantumNous/astrlink-guard',
      variant: 'int8',
    });
    expect(calls).toEqual([
      { url: 'http://100.89.187.0:18081/health', method: 'GET', auth: null },
      { url: 'http://100.89.187.0:18081/detect', method: 'POST', auth: null },
    ]);
  });

  it('reports probe failure on 404 or unhealthy status', async () => {
    const fetchImpl: GuardFetch = () => Promise.resolve(jsonResponse({ error: 'not found' }, 404));
    const result = await probeRemoteGuard('http://100.89.187.0:18081', { fetchImpl });
    expect(result.available).toBe(false);
    expect(result.error).toContain('404');
  });

  it('converts Unicode code-point offsets accurately when text contains surrogate pairs', async () => {
    // "🚀 张伟" has code points: 0='🚀'(2 UTF-16 units), 1=' ', 2='张', 3='伟' -> cp [2, 4)
    const text = '🚀 张伟的密钥是 sk-live-secret';
    const fetchImpl: GuardFetch = (_input, init) => {
      const req = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        text: string;
        threshold: number;
      };
      expect(req.text).toBe(text);
      expect(req.threshold).toBe(0.8);
      return Promise.resolve(
        jsonResponse({
          spans: [
            { label: 'private_person', start: 2, end: 4, score: 0.98 },
            { label: 'API_KEY', start: 9, end: 23, score: 0.95 },
            { label: 'SECRET', start: 0, end: 1, score: 0.2 },
          ],
        }),
      );
    };

    const spans = await detectRemoteGuard('http://100.89.187.0:18081', text, 0.8, { fetchImpl });
    expect(spans).toHaveLength(2);
    expect(spans[0]).toMatchObject({ type: 'NAME', value: '张伟' });
    expect(text.slice(spans[0]!.start, spans[0]!.end)).toBe('张伟');
    expect(spans[1]).toMatchObject({ type: 'SECRET', value: 'sk-live-secret' });
    expect(text.slice(spans[1]!.start, spans[1]!.end)).toBe('sk-live-secret');
  });

  it('runs GuardManager detection & test via external URL without local weights installed', async () => {
    const remoteFetch: GuardFetch = (url) => {
      if (url.endsWith('/detect')) {
        return Promise.resolve(
          jsonResponse({
            spans: [
              { label: 'private_person', start: 3, end: 5, score: 0.96 },
              { label: 'email', start: 8, end: 23, score: 0.94 },
            ],
          }),
        );
      }
      return Promise.resolve(
        jsonResponse({ status: 'ok', model: 'QuantumNous/astrlink-guard', variant: 'int8' }),
      );
    };
    const settings: GuardSettings = {
      ...defaultGuardSettings,
      enabled: true,
      remoteUrl: 'http://100.89.187.0:18081',
      skipLabels: ['email'],
    };
    const manager = new GuardManager('/virtual/data', settings, {
      source: emptySource(),
      remoteFetchImpl: remoteFetch,
      loadInference: () => Promise.reject(new Error('local ONNX must not load in remote mode')),
    });

    try {
      expect(manager.status()).toMatchObject({
        state: 'ready',
        installed: false,
        error: null,
      });
      expect(manager.detector).toBeDefined();

      const testResult = await manager.test('联系人张伟邮箱 foo@example.com');
      expect(testResult.spans).toHaveLength(1);
      expect(testResult.spans[0]?.type).toBe('NAME');
      expect(testResult.text).not.toContain('张伟');
      expect(testResult.text).toContain('foo@example.com');
    } finally {
      await manager.close();
    }
  });
});
