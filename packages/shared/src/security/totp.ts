import { createHmac, randomBytes } from 'node:crypto';
import { constantTimeEqual, hashPassword, verifyPassword } from './crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BASE32_LOOKUP = new Map<string, number>(
  [...BASE32_ALPHABET].map((char, index) => [char, index]),
);
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const DEFAULT_TOTP_STEP_SECONDS = 30;
export const DEFAULT_TOTP_DIGITS = 6;
export const DEFAULT_TOTP_WINDOW = 1;
export const DEFAULT_RECOVERY_CODE_COUNT = 8;

const TOTP_CODE_RE = /^\d{6}$/;

/** Encodes raw bytes as RFC 4648 Base32 without padding. */
export function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

/** Decodes RFC 4648 Base32 (ignoring whitespace, hyphens, and trailing `=` padding). */
export function decodeBase32(encoded: string): Buffer {
  const normalized = encoded.replace(/[\s=-]+/g, '').toUpperCase();
  if (normalized.length === 0) {
    throw new Error('Base32 secret must not be empty');
  }
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of normalized) {
    const idx = BASE32_LOOKUP.get(char);
    if (idx === undefined) {
      throw new Error(`Invalid Base32 character "${char}"`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Generates a random TOTP secret encoded in Base32 (default 20 bytes / 160 bits). */
export function generateTotpSecret(bytes = 20): string {
  if (!Number.isInteger(bytes) || bytes < 10) {
    throw new Error('TOTP secret must be at least 10 bytes');
  }
  return encodeBase32(randomBytes(bytes));
}

/** Computes the RFC 6238 counter step for a Unix epoch millisecond timestamp. */
export function totpTimeStep(nowMs: number, stepSeconds = DEFAULT_TOTP_STEP_SECONDS): number {
  return Math.floor(nowMs / 1000 / stepSeconds);
}

function generateHotp(secretBytes: Uint8Array, counter: number, digits: number): string {
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', secretBytes).update(counterBuf).digest();
  const lastByte = hmac[hmac.length - 1] ?? 0;
  const offset = lastByte & 0x0f;
  const binary =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    (((hmac[offset + 1] ?? 0) & 0xff) << 16) |
    (((hmac[offset + 2] ?? 0) & 0xff) << 8) |
    ((hmac[offset + 3] ?? 0) & 0xff);
  const mod = 10 ** digits;
  return String(binary % mod).padStart(digits, '0');
}

/** Generates a 6-digit RFC 6238 TOTP code for the given Base32 secret and timestamp. */
export function generateTotpCode(
  secretBase32: string,
  nowMs = Date.now(),
  stepSeconds = DEFAULT_TOTP_STEP_SECONDS,
  digits = DEFAULT_TOTP_DIGITS,
): string {
  const secretBytes = decodeBase32(secretBase32);
  return generateHotp(secretBytes, totpTimeStep(nowMs, stepSeconds), digits);
}

export interface VerifyTotpOptions {
  nowMs?: number;
  window?: number;
  stepSeconds?: number;
  digits?: number;
  /** Rejects matched steps `<= lastUsedStep` to prevent intra-window OTP replay. */
  lastUsedStep?: number | null;
}

export type VerifyTotpResult =
  | { ok: true; step: number }
  | { ok: false; reason: 'invalid_format' | 'invalid_code' | 'replayed' };

/** Verifies a 6-digit TOTP code with symmetric window skew and optional replay guard. */
export function verifyTotpCode(
  secretBase32: string,
  rawCode: string,
  options?: VerifyTotpOptions,
): VerifyTotpResult {
  const code = rawCode.replace(/\s+/g, '');
  const digits = options?.digits ?? DEFAULT_TOTP_DIGITS;
  if (digits === DEFAULT_TOTP_DIGITS ? !TOTP_CODE_RE.test(code) : !/^\d+$/.test(code)) {
    return { ok: false, reason: 'invalid_format' };
  }

  let secretBytes: Buffer;
  try {
    secretBytes = decodeBase32(secretBase32);
  } catch {
    return { ok: false, reason: 'invalid_code' };
  }

  const stepSeconds = options?.stepSeconds ?? DEFAULT_TOTP_STEP_SECONDS;
  const window = options?.window ?? DEFAULT_TOTP_WINDOW;
  const currentStep = totpTimeStep(options?.nowMs ?? Date.now(), stepSeconds);
  const lastUsedStep = options?.lastUsedStep ?? null;

  let matchedStep: number | null = null;
  for (let offset = -window; offset <= window; offset += 1) {
    const candidateStep = currentStep + offset;
    if (candidateStep < 0) continue;
    const expected = generateHotp(secretBytes, candidateStep, digits);
    if (constantTimeEqual(code, expected)) {
      matchedStep = candidateStep;
      break;
    }
  }

  if (matchedStep === null) {
    return { ok: false, reason: 'invalid_code' };
  }
  if (lastUsedStep !== null && matchedStep <= lastUsedStep) {
    return { ok: false, reason: 'replayed' };
  }
  return { ok: true, step: matchedStep };
}

/** Builds a standard `otpauth://totp/...` URI compatible with authenticator apps. */
export function buildOtpAuthUri(options: {
  secret: string;
  accountName?: string;
  issuer?: string;
  digits?: number;
  period?: number;
}): string {
  const issuer = options.issuer ?? 'Message Gateway';
  const accountName = options.accountName ?? 'admin';
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}`;
  const params = new URLSearchParams({
    secret: options.secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(options.digits ?? DEFAULT_TOTP_DIGITS),
    period: String(options.period ?? DEFAULT_TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** Generates unambiguous one-time recovery codes formatted as `XXXX-XXXX`. */
export function generateRecoveryCodes(count = DEFAULT_RECOVERY_CODE_COUNT): string[] {
  const codes: string[] = [];
  const alphabetLen = RECOVERY_ALPHABET.length;
  for (let i = 0; i < count; i += 1) {
    let raw = '';
    while (raw.length < 8) {
      const byte = randomBytes(1)[0] ?? 0;
      // Reject values causing modulo bias (`256 % 32 === 0`, so exact multiple here).
      raw += RECOVERY_ALPHABET[byte % alphabetLen];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return codes;
}

/** Normalizes user-entered recovery codes (strips dashes/spaces, uppercases). */
export function normalizeRecoveryCode(raw: string): string {
  return raw.replace(/[\s-]+/g, '').toUpperCase();
}

export async function hashRecoveryCode(code: string): Promise<string> {
  return hashPassword(normalizeRecoveryCode(code));
}

export async function verifyRecoveryCode(code: string, encodedHash: string): Promise<boolean> {
  const normalized = normalizeRecoveryCode(code);
  if (normalized.length < 6) return false;
  return verifyPassword(normalized, encodedHash);
}
