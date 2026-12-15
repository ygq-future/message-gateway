import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema, createServiceLogger, type CanonicalEvent } from '@mg/shared';
import { createAiProvider, setAiMasterSwitch } from './providers';
import { runAiPipeline } from './pipeline';
import type { AiModule, AiPatch } from './types';
import type { DetectedSpan, RedactionDetector } from '../redaction/types';
import { createTestRuntime, FakeGuardController, TEST_ENCRYPT_KEY } from '../testing';
import type { WebhookHubRuntime } from '../runtime';

const NOW_MS = 1_700_000_000_000;
const NAME = '张伟';
const ADDRESS = '北京市朝阳区建国路88号';
const PHONE = '13800138000';

function makeEvent(content: string): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-guard-1',
    idempotencyKey: 'idem-guard-1',
    sourceType: 'sms',
    sourceKey: 'android-sms',
    occurredAt: '2026-12-11T01:00:00.000Z',
    receivedAt: '2026-12-11T01:00:01.000Z',
    sender: { name: 'Bank' },
    title: '投递通知',
    content,
    tags: [],
    metadata: {},
  });
}

function contextualSpans(text: string): DetectedSpan[] {
  const spans: DetectedSpan[] = [];
  const collect = (needle: string, type: DetectedSpan['type']): void => {
    const start = text.indexOf(needle);
    if (start === -1) return;
    spans.push({
      start,
      end: start + needle.length,
      type,
      value: needle,
      ruleId: `guard-${type}`,
      ruleKey: `astrlink:${type}`,
      sortOrder: 1000,
    });
  };
  collect(NAME, 'NAME');
  collect(ADDRESS, 'ADDRESS');
  return spans;
}

class ContextualGuardDetector implements RedactionDetector {
  readonly id = 'astrlink-guard';
  detect(text: string): Promise<DetectedSpan[]> {
    return Promise.resolve(contextualSpans(text));
  }
}

class BrokenGuardDetector implements RedactionDetector {
  readonly id = 'astrlink-guard';
  detect(): Promise<DetectedSpan[]> {
    return Promise.reject(new Error('onnx inference failed'));
  }
}

class CountingGuardDetector implements RedactionDetector {
  readonly id = 'astrlink-guard';
  calls = 0;
  detect(text: string): Promise<DetectedSpan[]> {
    this.calls += 1;
    return Promise.resolve(contextualSpans(text));
  }
}

class LeakyBrokenDetector implements RedactionDetector {
  readonly id = 'astrlink-guard';
  detect(): Promise<DetectedSpan[]> {
    return Promise.reject(new Error('GET https://secret.example/hf?token=abc failed'));
  }
}

/** Echoes the placeholder-safe text back as the summary, so restoration is observable. */
function echoModule(): AiModule {
  return {
    id: 'echo',
    run(aiSafeEvent): Promise<AiPatch> {
      return Promise.resolve({
        shouldNotify: true,
        urgency: 'normal',
        category: 'test',
        title: '',
        summary: aiSafeEvent.content,
        keyPoints: [],
        actions: [],
        reason: 'echo',
        tags: [],
      });
    },
  };
}

function seedProvider(runtime: WebhookHubRuntime): void {
  createAiProvider(
    runtime.db,
    {
      name: 'Mock provider',
      baseUrl: 'https://ai.test/v1',
      model: 'mock-1',
      apiKey: 'provider-secret',
      timeoutMs: 2000,
      priority: 10,
      enabled: true,
    },
    TEST_ENCRYPT_KEY,
    NOW_MS,
  );
  setAiMasterSwitch(runtime.db, true, NOW_MS);
}

describe('AstrLink Guard in the AI redaction path', () => {
  it('masks contextual names and addresses before AI and restores them afterwards', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      guard: new FakeGuardController({
        detector: new ContextualGuardDetector(),
        state: 'ready',
        installed: true,
      }),
    });
    try {
      seedProvider(runtime);

      const content = `${NAME} 住在${ADDRESS}，联系电话 ${PHONE}`;
      const result = await runAiPipeline(runtime.db, {
        event: makeEvent(content),
        encryptKey: TEST_ENCRYPT_KEY,
        now: () => NOW_MS,
        module: echoModule(),
        detector: runtime.resolveAiDetector(),
      });

      expect(result.status).toBe('ok');
      const safeContent = result.aiSafeEvent?.content ?? '';
      expect(safeContent).not.toContain(NAME);
      expect(safeContent).not.toContain(ADDRESS);
      expect(safeContent).not.toContain(PHONE);
      expect(safeContent).toContain('{{NAME_');
      expect(safeContent).toContain('{{ADDRESS_');
      expect(safeContent).toContain('{{PHONE_');

      const ruleKeys = (result.reports ?? []).flatMap((report) =>
        report.spans.map((span) => span.ruleKey),
      );
      expect(ruleKeys).toContain('astrlink:NAME');
      expect(ruleKeys).toContain('astrlink:ADDRESS');

      expect(result.rawPatch?.summary).toContain('{{NAME_');
      expect(result.patch?.summary).toBe(content);
    } finally {
      runtime.close();
    }
  });

  it('falls back to regex-only redaction when model inference throws', async () => {
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      guard: new FakeGuardController({
        detector: new BrokenGuardDetector(),
        state: 'ready',
        installed: true,
      }),
    });
    try {
      seedProvider(runtime);

      const content = `${NAME} 住在${ADDRESS}，联系电话 ${PHONE}`;
      const result = await runAiPipeline(runtime.db, {
        event: makeEvent(content),
        encryptKey: TEST_ENCRYPT_KEY,
        now: () => NOW_MS,
        module: echoModule(),
        detector: runtime.resolveAiDetector(),
      });

      expect(result.status).toBe('ok');
      const safeContent = result.aiSafeEvent?.content ?? '';
      expect(safeContent).toContain(NAME);
      expect(safeContent).toContain(ADDRESS);
      expect(safeContent).not.toContain(PHONE);
      expect(safeContent).toContain('{{PHONE_');
      expect(result.patch?.summary).toBe(content);
    } finally {
      runtime.close();
    }
  });

  it('leaves contextual text untouched when the guard is disabled', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedProvider(runtime);

      const content = `${NAME} 住在${ADDRESS}，联系电话 ${PHONE}`;
      const result = await runAiPipeline(runtime.db, {
        event: makeEvent(content),
        encryptKey: TEST_ENCRYPT_KEY,
        now: () => NOW_MS,
        module: echoModule(),
        detector: runtime.resolveAiDetector(),
      });

      const safeContent = result.aiSafeEvent?.content ?? '';
      expect(safeContent).toContain(NAME);
      expect(safeContent).toContain(ADDRESS);
      expect(safeContent).toContain('{{PHONE_');
      expect(result.patch?.summary).toBe(content);
    } finally {
      runtime.close();
    }
  });

  it('never resolves the model on the fast-path AI bypass', async () => {
    const detector = new CountingGuardDetector();
    const guard = new FakeGuardController({ detector, state: 'ready', installed: true });
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      seedProvider(runtime);

      const result = await runtime.analyzeEvent(makeEvent(`${NAME} 住在${ADDRESS}`), {
        policy: 'skip_fast_path',
        module: echoModule(),
      });

      expect(result.status).toBe('skipped');
      expect(result.externalRequestMade).toBe(false);
      expect(detector.calls).toBe(0);
      expect(guard.detectorReads).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('never resolves the model when the AI master switch is off', async () => {
    const detector = new CountingGuardDetector();
    const guard = new FakeGuardController({ detector, state: 'ready', installed: true });
    const runtime = createTestRuntime({ now: () => NOW_MS, guard });
    try {
      const result = await runtime.analyzeEvent(makeEvent(`${NAME} 住在${ADDRESS}`), {
        module: echoModule(),
      });

      expect(result.status).toBe('skipped');
      expect(detector.calls).toBe(0);
      expect(guard.detectorReads).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('logs only a safe operation code when inference fails', async () => {
    const lines: string[] = [];
    const logger = createServiceLogger({
      service: 'webhook-hub-test',
      level: 'warn',
      now: () => NOW_MS,
      write: (line) => {
        lines.push(line);
      },
    });
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      logger,
      guard: new FakeGuardController({
        detector: new LeakyBrokenDetector(),
        state: 'ready',
        installed: true,
      }),
    });
    try {
      seedProvider(runtime);

      const result = await runtime.analyzeEvent(makeEvent(`${NAME} 住在${ADDRESS}`), {
        module: echoModule(),
      });

      expect(result.status).toBe('ok');
      const logged = lines.join('\n');
      expect(logged).toContain('guard_inference');
      expect(logged).not.toContain('secret.example');
      expect(logged).not.toContain('token=abc');
    } finally {
      runtime.close();
    }
  });
});
