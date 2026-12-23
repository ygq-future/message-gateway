import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema, type CanonicalEvent } from '@mg/shared';
import { AI_INPUT_WINDOW } from '@mg/shared/contracts';
import { runAiPipeline } from '../../src/ai/pipeline';
import { AI_REDACTION_WINDOW } from '../../src/ai/triage';
import type { FetchLike } from '../../src/ai/types';
import { buildAiSafeEvent } from '../../src/redaction/ai-safe-event';
import { PlaceholderVault } from '../../src/redaction/placeholder-vault';
import { RegexDetector } from '../../src/redaction/regex-detector';
import { listEnabledRedactionRules } from '../../src/redaction/rules';
import type { DetectedSpan, RedactionDetector } from '../../src/redaction/types';
import {
  compactTextUrls,
  findUrlCompactionSpans,
  URL_COMPACTION_RULE_KEY,
} from '../../src/redaction/url-compaction';
import { createTestRuntime, seedQualifiedAiProvider, TEST_ENCRYPT_KEY } from '../testing';

const NOW_MS = 1_700_000_000_000;

function makeEvent(content: string, title = 'Account notification'): CanonicalEvent {
  return canonicalEventSchema.parse({
    schemaVersion: 1,
    eventId: 'evt-url-compact-1',
    idempotencyKey: 'idem-url-compact-1',
    sourceType: 'email',
    sourceKey: 'inbox',
    occurredAt: '2026-12-23T08:00:00.000Z',
    receivedAt: '2026-12-23T08:00:01.000Z',
    sender: { name: 'Example', address: 'no-reply@example.com' },
    title,
    content,
    tags: ['email'],
    metadata: {},
  });
}

function chatResponse(payload: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

describe('pre-redaction URL compaction', () => {
  it('compacts long query/fragment tails and opaque path tokens while keeping readable slugs and short URLs intact', () => {
    const longQuery =
      'token=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9&utm_source=newsletter&sig=9f8a7b6c5d4e3f2a';
    const longFragment = 'state=eyJub25jZSI6ImFiY2RlZjAxMjM0NTY3ODkwMTIzNDU2Nzg5MCJ9&step=verify';
    const opaqueJwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkFsaWNlIn0';
    const readableSlug = 'how-to-configure-message-gateway-notifications-on-linux-with-docker';
    const shortUrl = 'https://example.org/confirm?token=abc123';

    const text = [
      `Verify: https://accounts.example.com/verify-email?${longQuery}.`,
      `Anchor: https://app.example.com/dashboard#${longFragment}`,
      `Magic: https://auth.example.com/magic/${opaqueJwt}?utm=1`,
      `Article: https://blog.example.com/2026/${readableSlug}`,
      `Short: ${shortUrl}`,
    ].join('\n');

    const spans = findUrlCompactionSpans(text);
    expect(spans).toHaveLength(3);
    expect(spans[0]?.value).toBe(longQuery);
    expect(spans[1]?.value).toBe(longFragment);
    expect(spans[2]?.value).toBe(`${opaqueJwt}?utm=1`);
    expect(spans.every((span) => span.ruleKey === URL_COMPACTION_RULE_KEY)).toBe(true);

    const compacted = compactTextUrls(text);
    expect(compacted.text).toContain('https://accounts.example.com/verify-email?_.');
    expect(compacted.text).toContain('https://app.example.com/dashboard#_');
    expect(compacted.text).toContain('https://auth.example.com/magic/_');
    expect(compacted.text).toContain(`https://blog.example.com/2026/${readableSlug}`);
    expect(compacted.text).toContain(shortUrl);
    expect(compacted.text).not.toContain(longQuery);
    expect(compacted.text).not.toContain(opaqueJwt);
  });

  it('disambiguates multiple URLs sharing the exact same host and path with distinct query parameters', async () => {
    const queryA = `id=111&tracking=${'a'.repeat(60)}`;
    const queryB = `id=222&tracking=${'b'.repeat(60)}`;
    const urlA = `https://links.example.com/click?${queryA}`;
    const urlB = `https://links.example.com/click?${queryB}`;
    const content = `Approve: ${urlA}\nReject: ${urlB}`;

    const seenByDetector: string[] = [];
    const detector: RedactionDetector = {
      id: 'spy',
      detect(text: string): DetectedSpan[] {
        seenByDetector.push(text);
        return [];
      },
    };

    const vault = new PlaceholderVault();
    try {
      const built = await buildAiSafeEvent(makeEvent(content), detector, vault);
      const safe = built.aiSafeEvent.content;
      expect(safe).not.toContain(queryA);
      expect(safe).not.toContain(queryB);
      expect(safe).toMatch(
        /^Approve: https:\/\/links\.example\.com\/click\?\{\{URL_[a-f0-9]{12}\}\}\nReject: https:\/\/links\.example\.com\/click\?\{\{URL_[a-f0-9]{12}\}\}$/,
      );

      // The detector received the slimmed text rather than the bloated query strings.
      const contentCall = seenByDetector.find((entry) => entry.includes('Approve:'));
      expect(contentCall).toBe(
        'Approve: https://links.example.com/click?_\nReject: https://links.example.com/click?_',
      );

      // Placeholders are distinct and restore byte-for-byte to their respective URLs.
      const placeholders = [...safe.matchAll(/\{\{URL_[a-f0-9]{12}\}\}/g)].map((m) => m[0]);
      expect(placeholders).toHaveLength(2);
      expect(placeholders[0]).not.toBe(placeholders[1]);

      const restored = vault.restore(safe);
      expect(restored.corrupted).toEqual([]);
      expect(restored.text).toBe(content);
    } finally {
      vault.destroy();
    }
  });

  it('subsumes compacted URL tails without nested placeholders when a detector matches the whole URL', async () => {
    const longQuery = `sig=${'z'.repeat(80)}&ref=alert`;
    const fullUrl = `https://secure.example.com/reset?${longQuery}`;
    const content = `Reset link: ${fullUrl} (expires soon)`;

    const wholeUrlDetector: RedactionDetector = {
      id: 'guard-like',
      detect(text: string): DetectedSpan[] {
        const match = /https:\/\/\S+/.exec(text);
        if (!match) return [];
        return [
          {
            start: match.index,
            end: match.index + match[0].length,
            type: 'URL',
            value: match[0],
            ruleId: 'astrlink-guard',
            ruleKey: 'astrlink-url',
            sortOrder: 0,
          },
        ];
      },
    };

    const vault = new PlaceholderVault();
    try {
      const built = await buildAiSafeEvent(makeEvent(content), wholeUrlDetector, vault);
      expect(built.aiSafeEvent.content).toMatch(
        /^Reset link: \{\{URL_[a-f0-9]{12}\}\} \(expires soon\)$/,
      );
      expect(built.aiSafeEvent.content).not.toContain('secure.example.com');

      const restored = vault.restore(built.aiSafeEvent.content);
      expect(restored.corrupted).toEqual([]);
      expect(restored.text).toBe(content);
    } finally {
      vault.destroy();
    }
  });

  it('shrinks URL-bloated emails before applying AI_REDACTION_WINDOW so body text stays inside the window', async () => {
    const trackingLinks = Array.from(
      { length: 12 },
      (_, idx) =>
        `Item ${idx}: https://track.example.com/r?u=${String(idx).padStart(2, '0')}&p=${'x'.repeat(500)}`,
    ).join('\n');
    const bodyPhone = '13800138000';
    const content = `${trackingLinks}\nImportant contact: ${bodyPhone}`;
    expect(content.length).toBeGreaterThan(
      AI_INPUT_WINDOW.maxChars + AI_INPUT_WINDOW.overlapChars * 2,
    );

    const detectorInputs: string[] = [];
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      const regex = new RegexDetector(listEnabledRedactionRules(runtime.db));
      const spyDetector: RedactionDetector = {
        id: 'spy-regex',
        detect(text: string): DetectedSpan[] {
          detectorInputs.push(text);
          return regex.detect(text);
        },
      };
      const vault = new PlaceholderVault();
      try {
        const built = await buildAiSafeEvent(
          makeEvent(content),
          spyDetector,
          vault,
          AI_REDACTION_WINDOW,
        );
        // After URL compaction, the entire content fits in a single pass with the phone intact.
        const contentInputs = detectorInputs.filter((entry) => entry.includes('Item 0:'));
        expect(contentInputs).toHaveLength(1);
        expect(contentInputs[0]!.length).toBeLessThan(800);
        expect(built.aiSafeEvent.content).toContain('Important contact: {{PHONE_');
        expect(built.aiSafeEvent.content).not.toContain(bodyPhone);

        const restored = vault.restore(built.aiSafeEvent.content);
        expect(restored.corrupted).toEqual([]);
        expect(restored.text).toBe(content);
      } finally {
        vault.destroy();
      }
    } finally {
      runtime.close();
    }
  });

  it('applies AI_REDACTION_WINDOW on the Chat AI path so dropped middle text is never sent to the detector', async () => {
    const middleSecret = 'sk-middle-never-leaves-host-0123456789abcdef';
    const longMiddleUrl = `https://ignored.example.com/mid?q=${'m'.repeat(120)}`;
    const headUrl = `https://accounts.example.com/confirm-email?token=${'h'.repeat(90)}`;
    const content = [
      `Confirm your email:\n${headUrl}`,
      'A'.repeat(4000),
      `${middleSecret} ${longMiddleUrl}`,
      'B'.repeat(4000),
      'Tail phone: 13900139000',
    ].join('\n');

    const detectorInputs: string[] = [];
    const outboundRequests: string[] = [];
    const fetchImpl: FetchLike = (_input, init) => {
      const raw = typeof init?.body === 'string' ? init.body : '';
      outboundRequests.push(raw);
      // Model omits the confirmation link on purpose to verify includeVerificationDetails + restore.
      return Promise.resolve(
        chatResponse({
          shouldNotify: true,
          urgency: 'high',
          category: 'verification',
          title: 'Confirm email',
          summary: 'Please complete verification.',
          keyPoints: [],
          actions: [],
          reason: 'confirmation email',
          tags: ['verification'],
        }),
      );
    };

    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      seedQualifiedAiProvider(runtime, { timeoutMs: 2000 }, { enableMaster: true, nowMs: NOW_MS });
      const regex = new RegexDetector(listEnabledRedactionRules(runtime.db));
      const spyDetector: RedactionDetector = {
        id: 'spy-regex',
        detect(text: string): DetectedSpan[] {
          detectorInputs.push(text);
          return regex.detect(text);
        },
      };

      const result = await runAiPipeline(runtime.db, {
        event: makeEvent(content),
        encryptKey: TEST_ENCRYPT_KEY,
        detector: spyDetector,
        fetchImpl,
        now: () => NOW_MS,
      });

      expect(result.status).toBe('ok');
      // Detector never received the middle chunk.
      expect(detectorInputs.some((chunk) => chunk.includes(middleSecret))).toBe(false);
      expect(detectorInputs.some((chunk) => chunk.includes('ignored.example.com'))).toBe(false);
      // Outbound AI request keeps the readable confirmation prefix without leaking the long token.
      expect(outboundRequests).toHaveLength(1);
      expect(outboundRequests[0]).toContain('https://accounts.example.com/confirm-email?{{URL_');
      expect(outboundRequests[0]).not.toContain('h'.repeat(90));
      expect(outboundRequests[0]).not.toContain('13900139000');
      // Restored summary appends the omitted confirmation URL intact without duplicating it.
      expect(result.patch?.summary).toContain(headUrl);
      expect(result.patch?.summary).not.toContain('{{URL_');
    } finally {
      runtime.close();
    }
  });

  it('does not duplicate a compacted confirmation URL when the AI already preserves it', async () => {
    const confirmUrl = `https://accounts.example.com/confirm-email?token=${'k'.repeat(80)}&src=mail`;
    const content = `Confirm your email address:\n${confirmUrl}`;

    const fetchImpl: FetchLike = (_input, init) => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        messages: Array<{ content: string }>;
      };
      const userMsg = body.messages[1]?.content ?? '';
      const compactedMatch =
        /https:\/\/accounts\.example\.com\/confirm-email\?\{\{URL_[a-f0-9]{12}\}\}/.exec(userMsg);
      if (!compactedMatch)
        throw new Error(`Expected compacted URL in outbound payload: ${userMsg}`);
      return Promise.resolve(
        chatResponse({
          shouldNotify: true,
          urgency: 'high',
          category: 'verification',
          title: 'Confirm email',
          summary: `Verify here: ${compactedMatch[0]}`,
          keyPoints: [],
          actions: [],
          reason: 'verification',
          tags: [],
        }),
      );
    };

    const runtime = createTestRuntime({ now: () => NOW_MS, fetchImpl });
    try {
      seedQualifiedAiProvider(runtime, { timeoutMs: 2000 }, { enableMaster: true, nowMs: NOW_MS });
      const result = await runAiPipeline(runtime.db, {
        event: makeEvent(content),
        encryptKey: TEST_ENCRYPT_KEY,
        fetchImpl,
        now: () => NOW_MS,
      });

      expect(result.status).toBe('ok');
      expect(result.patch?.summary).toBe(`Verify here: ${confirmUrl}`);
    } finally {
      runtime.close();
    }
  });
});
