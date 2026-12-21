import { describe, expect, it } from 'bun:test';
import { createServiceLogger } from '@mg/shared';
import { eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultGuardSettings } from '@mg/shared/contracts';
import type { GuardSettings, GuardStatus } from '@mg/shared/contracts';
import { systemSettings } from '../../src/db';
import type { DetectedSpan, RedactionDetector } from '../../src/redaction/types';
import { createWebhookHubRuntime, type WebhookHubRuntime } from '../../src/runtime';
import { GUARD_SETTINGS_SETTING_KEY, getGuardSettings, setGuardSettings } from '../../src/settings';
import {
  adminCookieHeader,
  createTestAdminApp,
  createTestRuntime,
  createTestSecrets,
  FAKE_GUARD_INSTALLATION,
  FakeGuardController,
} from '../testing';

const NOW_MS = 1_700_000_000_000;
const NAME = '张伟';
const ADDRESS = '北京市朝阳区建国路88号';

const CUSTOM_SETTINGS: GuardSettings = {
  enabled: true,
  threshold: 0.62,
  idleMs: 60_000,
  skipLabels: ['url', 'ip_address'],
};

interface GuardEnvelope {
  ok: boolean;
  settings: GuardSettings;
  state: GuardStatus['state'];
  installed: boolean;
  receivedBytes: number;
  totalBytes: number;
  error: unknown;
}

interface InstallationEnvelope {
  ok: boolean;
  directory: string;
  files: { name: string; size: number; url: string }[];
}

interface TestEnvelope {
  ok: boolean;
  text?: string;
  spans?: Array<{
    start: number;
    end: number;
    type: string;
    placeholder: string;
    ruleId: string;
    ruleKey: string;
  }>;
  error?: unknown;
}

function adminHeaders(): Record<string, string> {
  return {
    'content-type': 'application/json',
    cookie: adminCookieHeader(NOW_MS),
  };
}

function putSettings(app: Hono, settings: GuardSettings | Record<string, unknown>) {
  return app.request('/api/guard', {
    method: 'PUT',
    headers: adminHeaders(),
    body: JSON.stringify(settings),
  });
}

function storedGuardRow(runtime: WebhookHubRuntime) {
  return runtime.db.db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.key, GUARD_SETTINGS_SETTING_KEY))
    .get();
}

/** Deterministic contextual spans; no model files or ONNX sessions are involved. */
class TestGuardDetector implements RedactionDetector {
  readonly id = 'astrlink-guard';

  detect(text: string): DetectedSpan[] {
    const spans: DetectedSpan[] = [];
    const add = (needle: string, type: DetectedSpan['type'], sortOrder: number): void => {
      const start = text.indexOf(needle);
      if (start === -1) return;
      spans.push({
        start,
        end: start + needle.length,
        type,
        value: needle,
        ruleId: `astrlink:${needle === NAME ? 'name' : 'address'}`,
        ruleKey: `astrlink:${type}`,
        sortOrder,
      });
    };
    add(NAME, 'NAME', 1);
    add(ADDRESS, 'ADDRESS', 2);
    return spans;
  }
}

function unavailableError(code: 'missing' | 'verification' | 'cooldown' | 'disabled'): Error {
  const error = new Error('AstrLink Guard model is not available');
  error.name = 'GuardUnavailableError';
  Object.assign(error, { code });
  return error;
}

describe('AstrLink Guard admin API', () => {
  it('serves default settings and status behind the admin session', async () => {
    const guard = new FakeGuardController();
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);

      const unauthorized = await app.request('/api/guard');
      expect(unauthorized.status).toBe(401);

      const res = await app.request('/api/guard', { headers: adminHeaders() });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as GuardEnvelope;
      expect(payload.ok).toBe(true);
      expect(payload.settings).toEqual(defaultGuardSettings);
      expect(payload.state).toBe('missing');
      expect(payload.installed).toBe(false);
      expect(payload.error).toBeNull();
      expect(guard.configured[0]).toEqual(defaultGuardSettings);
    } finally {
      runtime.close();
    }
  });

  it('persists installation settings and reports loading while the model warms up', async () => {
    const guard = new FakeGuardController({ state: 'installed', installed: true });
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);

      const putRes = await putSettings(app, CUSTOM_SETTINGS);
      expect(putRes.status).toBe(200);
      const putPayload = (await putRes.json()) as GuardEnvelope;
      expect(putPayload.ok).toBe(true);
      expect(putPayload.settings).toEqual(CUSTOM_SETTINGS);
      expect(putPayload.state).toBe('loading');
      expect(putPayload.installed).toBe(true);
      expect(guard.configured.at(-1)).toEqual(CUSTOM_SETTINGS);
      expect(getGuardSettings(runtime.db)).toEqual(CUSTOM_SETTINGS);

      const getRes = await app.request('/api/guard', { headers: adminHeaders() });
      const getPayload = (await getRes.json()) as GuardEnvelope;
      expect(getPayload.settings).toEqual(CUSTOM_SETTINGS);
      expect(getPayload.state).toBe('loading');

      const stored = storedGuardRow(runtime);
      expect(stored).toBeDefined();
      expect(stored?.valueJson).not.toContain('mirror');
      expect(JSON.parse(stored?.valueJson ?? '{}')).toEqual(CUSTOM_SETTINGS);
    } finally {
      runtime.close();
    }
  });

  it('accepts the resident idle policy', async () => {
    const guard = new FakeGuardController();
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);
      const resident: GuardSettings = { enabled: false, threshold: 0.5, idleMs: null };

      const res = await putSettings(app, resident);
      expect(res.status).toBe(200);
      const payload = (await res.json()) as GuardEnvelope;
      expect(payload.settings).toEqual(resident);
      expect(getGuardSettings(runtime.db)).toEqual(resident);
    } finally {
      runtime.close();
    }
  });

  it('rejects partial, out-of-range and removed settings fields', async () => {
    const guard = new FakeGuardController();
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);
      const invalidBodies: unknown[] = [
        { ...CUSTOM_SETTINGS, threshold: 1.5 },
        { ...CUSTOM_SETTINGS, skipLabels: ['unknown'] },
        { ...CUSTOM_SETTINGS, skipLabels: ['url', 'url'] },
        { ...CUSTOM_SETTINGS, idleMs: 500 },
        { ...CUSTOM_SETTINGS, idleMs: 1.5 },
        { ...CUSTOM_SETTINGS, mirrorUrl: 'https://mirror.test/hf' },
        { ...CUSTOM_SETTINGS, extra: true },
        { enabled: true, threshold: 0.8 },
        { enabled: 'yes', threshold: 0.8, idleMs: 300_000 },
      ];
      for (const body of invalidBodies) {
        const res = await putSettings(app, body as Record<string, unknown>);
        expect(res.status).toBe(400);
        const payload = (await res.json()) as { ok: boolean; error: string };
        expect(payload.ok).toBe(false);
        expect(payload.error).toContain('Invalid AstrLink Guard settings');
      }

      expect(getGuardSettings(runtime.db)).toEqual(defaultGuardSettings);
      // Only the startup configure call happened: rejected payloads never reach the manager.
      expect(guard.configured).toHaveLength(1);
    } finally {
      runtime.close();
    }
  });

  it('refuses to enable a missing model without committing posted settings', async () => {
    const guard = new FakeGuardController({ state: 'missing', installed: false });
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);

      const wanted: GuardSettings = { ...CUSTOM_SETTINGS, enabled: false };
      const seed = await putSettings(app, wanted);
      expect(seed.status).toBe(200);

      const res = await putSettings(app, CUSTOM_SETTINGS);
      expect(res.status).toBe(409);
      const payload = (await res.json()) as GuardEnvelope & { error: string };
      expect(payload.ok).toBe(false);
      expect(payload.state).toBe('missing');
      expect(payload.installed).toBe(false);
      expect(payload.settings).toEqual(wanted);
      expect(payload.error).toContain('not installed');

      expect(getGuardSettings(runtime.db)).toEqual(wanted);
      // The refused enable never reaches the manager and the posted fields stay uncommitted.
      expect(guard.configured.at(-1)).toEqual(wanted);
      expect(guard.configured).toHaveLength(2);
    } finally {
      runtime.close();
    }
  });

  it('serves the installation directory and pinned file links', async () => {
    const guard = new FakeGuardController();
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);

      const unauthorized = await app.request('/api/guard/installation');
      expect(unauthorized.status).toBe(401);

      const res = await app.request('/api/guard/installation', { headers: adminHeaders() });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as InstallationEnvelope;
      expect(payload.ok).toBe(true);
      expect(payload.directory).toBe(FAKE_GUARD_INSTALLATION.directory);
      expect(payload.files).toEqual(FAKE_GUARD_INSTALLATION.files);
      for (const file of payload.files) {
        expect(file.url).toStartWith('https://huggingface.co/');
        expect(file.size).toBeGreaterThan(0);
      }
    } finally {
      runtime.close();
    }
  });

  it('starts an automatic model download and reports byte progress', async () => {
    const guard = new FakeGuardController();
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/guard/download', {
        method: 'POST',
        headers: adminHeaders(),
      });

      expect(res.status).toBe(200);
      const payload = (await res.json()) as GuardEnvelope;
      expect(payload.ok).toBe(true);
      expect(payload.state).toBe('downloading');
      expect(payload.receivedBytes).toBe(1024);
      expect(payload.totalBytes).toBe(4096);
      expect(guard.downloadCount).toBe(1);
    } finally {
      runtime.close();
    }
  });

  it('verifies manually placed weights without fetching the network', async () => {
    const guard = new FakeGuardController();
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/guard/install', {
        method: 'POST',
        headers: adminHeaders(),
      });

      expect(res.status).toBe(200);
      const payload = (await res.json()) as GuardEnvelope;
      expect(payload.ok).toBe(true);
      expect(payload.state).toBe('installed');
      expect(payload.installed).toBe(true);
      expect(guard.installCount).toBe(1);
      expect(guard.downloadCount).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('surfaces a download failure without echoing remote URLs', async () => {
    const guard = new FakeGuardController({
      downloadError: new Error(
        'Model source returned HTTP 503 for https://huggingface.co/QuantumNous/astrlink-guard',
      ),
    });
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/guard/download', {
        method: 'POST',
        headers: adminHeaders(),
      });

      expect(res.status).toBe(502);
      const payload = (await res.json()) as { ok: boolean; error: string };
      expect(payload.ok).toBe(false);
      expect(payload.error).toBe('AstrLink Guard model download failed');
      expect(JSON.stringify(payload)).not.toContain('huggingface.co');
    } finally {
      runtime.close();
    }
  });

  it('surfaces an installation failure without leaking paths', async () => {
    const guard = new FakeGuardController({
      installError: new Error('EACCES: permission denied, open /srv/data/models/astrlink-guard'),
    });
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/guard/install', {
        method: 'POST',
        headers: adminHeaders(),
      });

      expect(res.status).toBe(502);
      const payload = (await res.json()) as { ok: boolean; error: string };
      expect(payload.ok).toBe(false);
      expect(payload.error).toBe('AstrLink Guard installation failed');
      const raw = JSON.stringify(payload);
      expect(raw).not.toContain('EACCES');
      expect(raw).not.toContain('/srv/data');
    } finally {
      runtime.close();
    }
  });

  it('retries a failed load and reports loading again', async () => {
    const guard = new FakeGuardController({ state: 'installed', installed: true });
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);
      const enable = await putSettings(app, CUSTOM_SETTINGS);
      expect(enable.status).toBe(200);

      const res = await app.request('/api/guard/retry', {
        method: 'POST',
        headers: adminHeaders(),
      });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as GuardEnvelope;
      expect(payload.ok).toBe(true);
      expect(payload.state).toBe('loading');
      expect(guard.retryCount).toBe(1);
    } finally {
      runtime.close();
    }
  });

  it('surfaces a retry failure without leaking error text', async () => {
    const guard = new FakeGuardController({ retryError: new Error('onnx session is corrupt') });
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/guard/retry', {
        method: 'POST',
        headers: adminHeaders(),
      });

      expect(res.status).toBe(502);
      const payload = (await res.json()) as { ok: boolean; error: string };
      expect(payload.ok).toBe(false);
      expect(payload.error).toBe('AstrLink Guard retry failed');
      expect(JSON.stringify(payload)).not.toContain('onnx');
    } finally {
      runtime.close();
    }
  });

  it('masks local test text through the real detector and vault without AI calls', async () => {
    const guard = new FakeGuardController({
      detector: new TestGuardDetector(),
      state: 'installed',
      installed: true,
    });
    const logLines: string[] = [];
    let aiCalls = 0;
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      guard,
      logger: createServiceLogger({
        service: 'guard-test',
        level: 'debug',
        now: () => NOW_MS,
        write: (line) => logLines.push(line),
      }),
      fetchImpl: () => {
        aiCalls += 1;
        return Promise.reject(new Error('AI fetch must not run during local tests'));
      },
    });
    try {
      const app = createTestAdminApp(runtime);
      const enable = await putSettings(app, CUSTOM_SETTINGS);
      expect(enable.status).toBe(200);

      const text = `联系人${NAME}，地址${ADDRESS}，验证码 482913`;
      const res = await app.request('/api/guard/test', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ text }),
      });

      expect(res.status).toBe(200);
      const payload = (await res.json()) as TestEnvelope;
      expect(payload.ok).toBe(true);
      expect(payload.text).not.toContain(NAME);
      expect(payload.text).not.toContain(ADDRESS);
      expect(payload.text).toContain('{{NAME_');
      expect(payload.text).toContain('{{ADDRESS_');
      expect(payload.spans).toHaveLength(2);
      expect(payload.spans?.[0]?.start).toBe(text.indexOf(NAME));
      expect(payload.spans?.[0]?.end).toBe(text.indexOf(NAME) + NAME.length);
      expect(payload.spans?.[0]?.placeholder).toMatch(/^\{\{NAME_[a-f0-9]{12,}\}\}$/);
      expect(payload.spans?.[1]?.start).toBe(text.indexOf(ADDRESS));
      expect(payload.spans?.[1]?.ruleKey).toBe('astrlink:ADDRESS');
      expect(JSON.stringify(payload)).not.toContain(NAME);
      expect(JSON.stringify(payload)).not.toContain(ADDRESS);
      expect(guard.testCount).toBe(1);
      expect(aiCalls).toBe(0);
      const logs = logLines.join('\n');
      expect(logs).not.toContain(NAME);
      expect(logs).not.toContain(ADDRESS);
      expect(logs).not.toContain('482913');
    } finally {
      runtime.close();
    }
  });

  it('rejects invalid, oversized and unavailable local tests', async () => {
    const guard = new FakeGuardController();
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);

      for (const body of [
        { text: 'a'.repeat(2001) },
        { text: '' },
        { text: 'hello', extra: true },
        { text: 42 },
        {},
      ]) {
        const res = await app.request('/api/guard/test', {
          method: 'POST',
          headers: adminHeaders(),
          body: JSON.stringify(body),
        });
        expect(res.status).toBe(400);
        const payload = (await res.json()) as { ok: boolean; error: string };
        expect(payload.ok).toBe(false);
        expect(payload.error).toBe('Invalid AstrLink Guard test request');
      }

      const invalidJson = await app.request('/api/guard/test', {
        method: 'POST',
        headers: adminHeaders(),
        body: '{',
      });
      expect(invalidJson.status).toBe(400);

      const unavailable = await app.request('/api/guard/test', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ text: 'hello' }),
      });
      expect(unavailable.status).toBe(409);
      const unavailablePayload = (await unavailable.json()) as { ok: boolean; error: string };
      expect(unavailablePayload.ok).toBe(false);
      expect(unavailablePayload.error).toContain('not installed');
      expect(guard.testCount).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('rejects local tests while detection is disabled', async () => {
    const guard = new FakeGuardController({
      detector: new TestGuardDetector(),
      state: 'installed',
      installed: true,
    });
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/guard/test', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ text: `联系人${NAME}` }),
      });

      expect(res.status).toBe(409);
      const payload = (await res.json()) as { ok: boolean; error: string };
      expect(payload.ok).toBe(false);
      expect(payload.error).toBe('AstrLink Guard detection is disabled');
      expect(guard.testCount).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('maps model failures and stale cooldowns to non-2xx without echoing text', async () => {
    const broken = new FakeGuardController({
      detector: new TestGuardDetector(),
      state: 'installed',
      installed: true,
      testError: new Error('inference failed for token 482913 at /srv/data/model.onnx'),
    });
    const brokenRuntime = createTestRuntime({ now: () => NOW_MS, guard: broken });
    try {
      const app = createTestAdminApp(brokenRuntime);
      const enable = await putSettings(app, CUSTOM_SETTINGS);
      expect(enable.status).toBe(200);

      const res = await app.request('/api/guard/test', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ text: `联系人${NAME}，验证码 482913` }),
      });
      expect(res.status).toBe(502);
      const payload = (await res.json()) as { ok: boolean; error: string };
      expect(payload.ok).toBe(false);
      expect(payload.error).toBe('AstrLink Guard local test failed');
      expect(JSON.stringify(payload)).not.toContain('482913');
      expect(JSON.stringify(payload)).not.toContain('/srv/data');
    } finally {
      brokenRuntime.close();
    }

    const cooling = new FakeGuardController({
      detector: new TestGuardDetector(),
      state: 'installed',
      installed: true,
      testError: unavailableError('cooldown'),
    });
    const coolingRuntime = createTestRuntime({ now: () => NOW_MS, guard: cooling });
    try {
      const app = createTestAdminApp(coolingRuntime);
      const enable = await putSettings(app, CUSTOM_SETTINGS);
      expect(enable.status).toBe(200);

      const res = await app.request('/api/guard/test', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ text: 'hello' }),
      });
      expect(res.status).toBe(409);
      const payload = (await res.json()) as { ok: boolean; error: string };
      expect(payload.ok).toBe(false);
      expect(payload.error).toBe('AstrLink Guard is cooling down after a failure');
      expect(payload.error).not.toBe('AstrLink Guard model is not installed');
      expect(cooling.testCount).toBe(1);
    } finally {
      coolingRuntime.close();
    }

    const racing = new FakeGuardController({
      detector: new TestGuardDetector(),
      state: 'installed',
      installed: true,
      testError: unavailableError('disabled'),
    });
    const racingRuntime = createTestRuntime({ now: () => NOW_MS, guard: racing });
    try {
      const app = createTestAdminApp(racingRuntime);
      const enable = await putSettings(app, CUSTOM_SETTINGS);
      expect(enable.status).toBe(200);

      const res = await app.request('/api/guard/test', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ text: 'hello' }),
      });
      expect(res.status).toBe(409);
      const payload = (await res.json()) as { ok: boolean; error: string };
      expect(payload.error).toBe('AstrLink Guard detection is disabled');
      expect(racing.testCount).toBe(1);
    } finally {
      racingRuntime.close();
    }
  });

  it('deletes weights, disables persisted detection and returns to missing', async () => {
    const guard = new FakeGuardController({
      detector: new TestGuardDetector(),
      state: 'ready',
      installed: true,
    });
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);
      const enable = await putSettings(app, CUSTOM_SETTINGS);
      expect(enable.status).toBe(200);

      const res = await app.request('/api/guard', {
        method: 'DELETE',
        headers: adminHeaders(),
      });

      expect(res.status).toBe(200);
      const payload = (await res.json()) as GuardEnvelope;
      expect(payload.ok).toBe(true);
      expect(payload.state).toBe('missing');
      expect(payload.installed).toBe(false);
      expect(payload.error).toBeNull();
      expect(payload.settings).toEqual({ ...CUSTOM_SETTINGS, enabled: false });
      expect(guard.deleteCount).toBe(1);
      expect(guard.detector).toBeUndefined();
      expect(getGuardSettings(runtime.db)).toEqual({ ...CUSTOM_SETTINGS, enabled: false });
      expect(guard.configured.at(-1)).toEqual({ ...CUSTOM_SETTINGS, enabled: false });
    } finally {
      runtime.close();
    }
  });

  it('returns the partial delete failure status without leaking raw paths', async () => {
    const guard = new FakeGuardController({
      detector: new TestGuardDetector(),
      state: 'ready',
      installed: true,
      deleteError: new Error('EPERM: unlink /srv/data/models/astrlink-guard/model_int8.onnx'),
    });
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);
      const enable = await putSettings(app, CUSTOM_SETTINGS);
      expect(enable.status).toBe(200);

      const res = await app.request('/api/guard', {
        method: 'DELETE',
        headers: adminHeaders(),
      });

      expect(res.status).toBe(200);
      const payload = (await res.json()) as GuardEnvelope;
      expect(payload.ok).toBe(true);
      expect(payload.state).toBe('error');
      expect(payload.installed).toBe(false);
      expect(payload.error).toBe('delete');
      expect(getGuardSettings(runtime.db)).toEqual({ ...CUSTOM_SETTINGS, enabled: false });
      const raw = JSON.stringify(payload);
      expect(raw).not.toContain('EPERM');
      expect(raw).not.toContain('/srv/data');
    } finally {
      runtime.close();
    }
  });

  it('answers a safe failure envelope when deletion rejects', async () => {
    const guard = new FakeGuardController({
      deleteThrows: new Error('EBUSY /srv/data/models/astrlink-guard'),
    });
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/guard', {
        method: 'DELETE',
        headers: adminHeaders(),
      });

      expect(res.status).toBe(502);
      const payload = (await res.json()) as { ok: boolean; error: string };
      expect(payload.ok).toBe(false);
      expect(payload.error).toBe('AstrLink Guard model deletion failed');
      const raw = JSON.stringify(payload);
      expect(raw).not.toContain('EBUSY');
      expect(raw).not.toContain('/srv/data');
      expect(getGuardSettings(runtime.db).enabled).toBe(false);
    } finally {
      runtime.close();
    }
  });

  it('closes the guard lifecycle when the runtime shuts down', () => {
    const guard = new FakeGuardController();
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    runtime.close();
    expect(guard.closed).toBe(true);
  });

  it('serves status from the real manager for a fresh data directory', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'mg-guard-'));
    const runtime = createWebhookHubRuntime({
      dbPath: ':memory:',
      secrets: { ...createTestSecrets(), dataDir },
      now: () => NOW_MS,
      disableAuditRetention: true,
    });
    try {
      const app = createTestAdminApp(runtime);
      const res = await app.request('/api/guard', { headers: adminHeaders() });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as GuardEnvelope;
      expect(payload.ok).toBe(true);
      expect(payload.state).toBe('missing');
      expect(payload.installed).toBe(false);
      expect(payload.settings).toEqual(defaultGuardSettings);
      expect(payload.totalBytes).toBeGreaterThan(0);
      expect(payload.receivedBytes).toBe(0);
    } finally {
      runtime.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('reconciles a persisted enabled flag whose model is missing', () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'mg-guard-reconcile-'));
    const dbPath = path.join(dataDir, 'webhook-hub.db');
    const secrets = { ...createTestSecrets(), dataDir };
    try {
      const first = createWebhookHubRuntime({
        dbPath,
        secrets,
        now: () => NOW_MS,
        disableAuditRetention: true,
      });
      setGuardSettings(first.db, CUSTOM_SETTINGS, NOW_MS);
      first.close();

      const guard = new FakeGuardController({ state: 'missing', installed: false });
      const runtime = createWebhookHubRuntime({
        dbPath,
        secrets,
        now: () => NOW_MS,
        disableAuditRetention: true,
        guard,
      });
      try {
        const reconciled: GuardSettings = { ...CUSTOM_SETTINGS, enabled: false };
        expect(getGuardSettings(runtime.db)).toEqual(reconciled);
        expect(guard.configured).toHaveLength(1);
        expect(guard.configured[0]).toEqual(reconciled);
      } finally {
        runtime.close();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('preserves valid fields from legacy rows and drops the removed mirror field', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      runtime.db.db
        .insert(systemSettings)
        .values({
          key: GUARD_SETTINGS_SETTING_KEY,
          valueJson: JSON.stringify({
            enabled: true,
            mirrorUrl: 'https://old.mirror.example',
            threshold: 0.62,
            idleMs: null,
          }),
          updatedAt: new Date(NOW_MS).toISOString(),
        })
        .run();

      expect(getGuardSettings(runtime.db)).toEqual({
        enabled: true,
        threshold: 0.62,
        idleMs: null,
      });

      setGuardSettings(runtime.db, { enabled: false, threshold: 0.62, idleMs: null }, NOW_MS);
      const stored = runtime.db.db
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.key, GUARD_SETTINGS_SETTING_KEY))
        .get();
      expect(stored?.valueJson).not.toContain('mirror');
      expect(JSON.parse(stored?.valueJson ?? '{}')).toEqual({
        enabled: false,
        threshold: 0.62,
        idleMs: null,
      });
    } finally {
      runtime.close();
    }
  });

  it('falls back field by field when persisted values are invalid', () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      runtime.db.db
        .insert(systemSettings)
        .values({
          key: GUARD_SETTINGS_SETTING_KEY,
          valueJson: JSON.stringify({ enabled: true, threshold: 2, idleMs: 500 }),
          updatedAt: new Date(NOW_MS).toISOString(),
        })
        .run();

      expect(getGuardSettings(runtime.db)).toEqual({
        enabled: true,
        threshold: defaultGuardSettings.threshold,
        idleMs: defaultGuardSettings.idleMs,
      });
    } finally {
      runtime.close();
    }
  });

  it('probes an external AstrLink Guard URL and allows enabling & testing without local install', async () => {
    const guard = new FakeGuardController({
      installed: false,
      state: 'missing',
      detector: new TestGuardDetector(),
    });
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const app = createTestAdminApp(runtime);

      const invalidProbe = await app.request('/api/guard/probe', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ remoteUrl: 'ftp://invalid.local' }),
      });
      expect(invalidProbe.status).toBe(400);

      const probe = await app.request('/api/guard/probe', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ remoteUrl: 'http://100.89.187.0:18081/detect' }),
      });
      expect(probe.status).toBe(200);
      expect(await probe.json()).toMatchObject({
        ok: true,
        available: true,
        url: 'http://100.89.187.0:18081',
        model: 'QuantumNous/astrlink-guard',
        variant: 'int8',
      });
      expect(guard.probeUrls).toEqual(['http://100.89.187.0:18081']);

      const saved = await putSettings(app, {
        enabled: true,
        threshold: 0.8,
        idleMs: 300_000,
        remoteUrl: 'http://100.89.187.0:18081/',
      });
      expect(saved.status).toBe(200);
      const savedBody = (await saved.json()) as GuardEnvelope;
      expect(savedBody).toMatchObject({
        ok: true,
        state: 'ready',
        installed: false,
        settings: { enabled: true, remoteUrl: 'http://100.89.187.0:18081' },
      });
      expect(getGuardSettings(runtime.db).remoteUrl).toBe('http://100.89.187.0:18081');

      const tested = await app.request('/api/guard/test', {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ text: `联系人 ${NAME}` }),
      });
      expect(tested.status).toBe(200);
      const testBody = (await tested.json()) as TestEnvelope;
      expect(testBody.ok).toBe(true);
      expect(testBody.text).not.toContain(NAME);
      expect(testBody.spans).toHaveLength(1);
    } finally {
      runtime.close();
    }
  });
});
