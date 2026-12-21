/**
 * Remote AstrLink Guard HTTP client.
 *
 * Talks to an operator-hosted AstrLink Guard service over private network (no Bearer auth):
 * - `GET  <base>/health` → `200 { status: "ok", model?, variant? }`
 * - `POST <base>/detect` → `{ text, threshold }` → `200 { spans: [{ label, start, end, score }] }`
 *
 * Offsets returned by the external service are Unicode code point indices (not UTF-8 bytes and
 * not UTF-16 code units), so we map them back to JS UTF-16 offsets before slicing.
 */

import { readResponseJsonWithLimit } from '@mg/shared';
import { z } from 'zod';
import { guardEntityByLabel, type GuardRemoteProbeResult } from '@mg/shared/contracts';
import { PLACEHOLDER_TYPES, type DetectedSpan, type PlaceholderType } from '../types';
import type { GuardFetch } from './download';

const GUARD_RULE_ID = 'astrlink-guard';
const REMOTE_PROBE_TIMEOUT_MS = 5_000;
const REMOTE_DETECT_TIMEOUT_MS = 10_000;
const PROBE_SAMPLE_TEXT = 'AstrLink Guard probe';

const healthResponseSchema = z.object({
  status: z.string(),
  model: z.string().optional(),
  variant: z.string().optional(),
});

const remoteSpanSchema = z.object({
  label: z.string().min(1),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  score: z.number().min(0).max(1),
});

const detectResponseSchema = z.object({
  spans: z.array(remoteSpanSchema),
});

const PLACEHOLDER_SET: Readonly<Record<string, PlaceholderType>> = Object.fromEntries(
  PLACEHOLDER_TYPES.map((type) => [type, type]),
);

const LABEL_ALIASES: Readonly<Record<string, PlaceholderType>> = {
  api_key: 'SECRET',
  token: 'SECRET',
  access_token: 'SECRET',
  auth_token: 'SECRET',
  password: 'SECRET',
  credential: 'SECRET',
  private_key: 'SECRET',
  secret_key: 'SECRET',
  person: 'NAME',
  per: 'NAME',
  location: 'ADDRESS',
  loc: 'ADDRESS',
  payment_card: 'BANK_CARD',
  credit_card: 'BANK_CARD',
  ip_address: 'IP',
  identity_card: 'ID_CARD',
  national_id: 'ID_CARD',
};

const RULE_KEY_BY_TYPE: Readonly<Record<PlaceholderType, string>> = {
  NAME: 'astrlink-private-person',
  ADDRESS: 'astrlink-private-address',
  ACCOUNT: 'astrlink-account',
  SECRET: 'astrlink-common-secret',
  PHONE: 'astrlink-phone',
  EMAIL: 'astrlink-email',
  DATE: 'astrlink-private-date',
  BANK_CARD: 'astrlink-payment-card',
  IP: 'astrlink-ip-address',
  URL: 'astrlink-url',
  ID_CARD: 'astrlink-id-card',
  OTP: 'astrlink-otp',
  CUSTOM: 'astrlink-remote-custom',
};

export function mapRemoteGuardLabel(rawLabel: string): PlaceholderType {
  const stripped = rawLabel.trim().replace(/^[BI]-/i, '');
  const lower = stripped.toLowerCase();
  const guardEntity = guardEntityByLabel[lower as keyof typeof guardEntityByLabel];
  if (guardEntity) return guardEntity;

  const upper = stripped.toUpperCase();
  const direct = PLACEHOLDER_SET[upper];
  if (direct) return direct;

  return LABEL_ALIASES[lower] ?? 'CUSTOM';
}

/**
 * Builds a code-point-index → UTF-16-code-unit-index table only when the input contains astral
 * characters (surrogate pairs). For BMP-only strings (ASCII, CJK) code point index === UTF-16 index.
 */
function buildCodePointOffsets(text: string): number[] | null {
  let hasAstral = false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      hasAstral = true;
      break;
    }
  }
  if (!hasAstral) return null;

  const offsets: number[] = [];
  for (let i = 0; i < text.length;) {
    offsets.push(i);
    const cp = text.codePointAt(i);
    i += cp !== undefined && cp > 0xffff ? 2 : 1;
  }
  offsets.push(text.length);
  return offsets;
}

export interface RemoteGuardClientOptions {
  fetchImpl?: GuardFetch;
  now?: () => number;
  timeoutMs?: number;
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'Request timed out';
    return error.message;
  }
  return String(error);
}

async function readRemoteError(response: Response): Promise<string> {
  try {
    const payload = (await readResponseJsonWithLimit(response, 64 * 1024)) as { error?: unknown };
    if (typeof payload.error === 'string' && payload.error.trim().length > 0) {
      return `HTTP ${response.status}: ${payload.error.trim()}`;
    }
  } catch {
    // Non-JSON or oversized error body; fall back to status code.
  }
  return `HTTP ${response.status}`;
}

/**
 * Verifies an external AstrLink Guard service is reachable and healthy via `GET /health`
 * followed by a lightweight `POST /detect` round-trip.
 */
export async function probeRemoteGuard(
  baseUrl: string,
  options?: RemoteGuardClientOptions,
): Promise<GuardRemoteProbeResult> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const now = options?.now ?? Date.now;
  const timeoutMs = options?.timeoutMs ?? REMOTE_PROBE_TIMEOUT_MS;
  const started = now();

  try {
    const healthRes = await fetchImpl(`${baseUrl}/health`, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!healthRes.ok) {
      return {
        available: false,
        url: baseUrl,
        latencyMs: Math.max(0, now() - started),
        error: await readRemoteError(healthRes),
      };
    }
    const healthParsed = healthResponseSchema.safeParse(
      await readResponseJsonWithLimit(healthRes, 64 * 1024),
    );
    if (!healthParsed.success || healthParsed.data.status.toLowerCase() !== 'ok') {
      return {
        available: false,
        url: baseUrl,
        latencyMs: Math.max(0, now() - started),
        error: 'Invalid /health response from AstrLink Guard service',
      };
    }

    const detectRes = await fetchImpl(`${baseUrl}/detect`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: PROBE_SAMPLE_TEXT, threshold: 0.8 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!detectRes.ok) {
      return {
        available: false,
        url: baseUrl,
        latencyMs: Math.max(0, now() - started),
        error: await readRemoteError(detectRes),
      };
    }
    const detectParsed = detectResponseSchema.safeParse(await readResponseJsonWithLimit(detectRes));
    if (!detectParsed.success) {
      return {
        available: false,
        url: baseUrl,
        latencyMs: Math.max(0, now() - started),
        error: 'Invalid /detect response schema from AstrLink Guard service',
      };
    }

    return {
      available: true,
      url: baseUrl,
      latencyMs: Math.max(0, now() - started),
      ...(healthParsed.data.model ? { model: healthParsed.data.model } : {}),
      ...(healthParsed.data.variant ? { variant: healthParsed.data.variant } : {}),
    };
  } catch (error) {
    return {
      available: false,
      url: baseUrl,
      latencyMs: Math.max(0, now() - started),
      error: errorText(error),
    };
  }
}

/**
 * Calls `POST <base>/detect` and translates Unicode code-point spans into `DetectedSpan[]`.
 */
export async function detectRemoteGuard(
  baseUrl: string,
  text: string,
  threshold: number,
  options?: RemoteGuardClientOptions,
): Promise<DetectedSpan[]> {
  if (text.length === 0) return [];
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? REMOTE_DETECT_TIMEOUT_MS;
  const clampedThreshold = Number.isFinite(threshold) ? Math.min(1, Math.max(0, threshold)) : 0.8;

  const response = await fetchImpl(`${baseUrl}/detect`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, threshold: clampedThreshold }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`Remote AstrLink Guard ${await readRemoteError(response)}`);
  }

  const parsed = detectResponseSchema.safeParse(await readResponseJsonWithLimit(response));
  if (!parsed.success) {
    throw new Error('Remote AstrLink Guard returned an invalid /detect payload');
  }
  if (parsed.data.spans.length === 0) return [];

  const cpOffsets = buildCodePointOffsets(text);
  const maxCp = cpOffsets ? cpOffsets.length - 1 : text.length;
  const detected: DetectedSpan[] = [];

  for (const span of parsed.data.spans) {
    if (span.score < clampedThreshold) continue;
    if (span.start >= span.end || span.end > maxCp) continue;
    const start = cpOffsets ? cpOffsets[span.start]! : span.start;
    const end = cpOffsets ? cpOffsets[span.end]! : span.end;
    if (start >= end) continue;
    const type = mapRemoteGuardLabel(span.label);
    detected.push({
      start,
      end,
      type,
      value: text.slice(start, end),
      ruleId: GUARD_RULE_ID,
      ruleKey: RULE_KEY_BY_TYPE[type],
      sortOrder: detected.length,
    });
  }

  return detected;
}
