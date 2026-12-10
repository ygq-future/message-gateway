import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from 'node:crypto';

const AES_ALGORITHM = 'aes-256-gcm';
const AES_KEY_BYTES = 32;
const AES_IV_BYTES = 12;
const AES_TAG_BYTES = 16;
const AES_HKDF_SALT = 'mg:aes-256-gcm:salt';
const AES_HKDF_INFO = 'mg:secret-encryption:v1';
const BASE64URL_RE = /^[A-Za-z0-9_-]*$/;

const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const SCRYPT_MIN_N = 1024;
const SCRYPT_MAX_N = 131_072;

export class SecretDecryptionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SecretDecryptionError';
  }
}

export class SecretRequiredError extends Error {
  constructor(message = 'Secret is required when no existing encrypted secret is stored') {
    super(message);
    this.name = 'SecretRequiredError';
  }
}

function toBuffer(input: string | Uint8Array): Buffer {
  if (typeof input === 'string') {
    return Buffer.from(input, 'utf8');
  }
  return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
}

/**
 * Constant-time equality comparison safe against length-based timing side channels.
 * Compares SHA-256 digests via `crypto.timingSafeEqual` alongside byte length equality.
 */
export function constantTimeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean {
  const bufA = toBuffer(a);
  const bufB = toBuffer(b);
  const hashA = createHash('sha256').update(bufA).digest();
  const hashB = createHash('sha256').update(bufB).digest();
  const digestsMatch = timingSafeEqual(hashA, hashB);
  return digestsMatch && bufA.length === bufB.length;
}

function deriveAes256Key(masterKey: string | Uint8Array): Buffer {
  if (typeof masterKey === 'string') {
    if (masterKey.trim().length === 0) {
      throw new Error('Encryption master key must not be empty');
    }
  } else if (masterKey.byteLength === 0) {
    throw new Error('Encryption master key must not be empty');
  }
  return Buffer.from(hkdfSync('sha256', masterKey, AES_HKDF_SALT, AES_HKDF_INFO, AES_KEY_BYTES));
}

/**
 * Encrypts a secret string with AES-256-GCM using a fresh 96-bit random IV per call.
 * Returns a compact dot-delimited payload: `<iv_b64url>.<tag_b64url>.<ciphertext_b64url>`.
 */
export function encryptSecret(
  plaintext: string,
  masterKey: string | Uint8Array,
  aad?: string,
): string {
  const key = deriveAes256Key(masterKey);
  const iv = randomBytes(AES_IV_BYTES);
  const cipher = createCipheriv(AES_ALGORITHM, key, iv, { authTagLength: AES_TAG_BYTES });
  if (aad !== undefined) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

/**
 * Decrypts an `iv.tag.ciphertext` payload produced by `encryptSecret`.
 * Throws `SecretDecryptionError` on malformed payloads, wrong keys/AAD, or tampered bytes.
 */
export function decryptSecret(
  payload: string,
  masterKey: string | Uint8Array,
  aad?: string,
): string {
  const parts = payload.split('.');
  if (parts.length !== 3) {
    throw new SecretDecryptionError('Invalid encrypted secret format: expected iv.tag.ciphertext');
  }
  const [ivPart, tagPart, ctPart] = parts;
  if (
    ivPart === undefined ||
    tagPart === undefined ||
    ctPart === undefined ||
    ivPart.length === 0 ||
    tagPart.length === 0 ||
    !BASE64URL_RE.test(ivPart) ||
    !BASE64URL_RE.test(tagPart) ||
    !BASE64URL_RE.test(ctPart)
  ) {
    throw new SecretDecryptionError('Invalid encrypted secret encoding');
  }

  const iv = Buffer.from(ivPart, 'base64url');
  const tag = Buffer.from(tagPart, 'base64url');
  const ciphertext = Buffer.from(ctPart, 'base64url');

  if (
    iv.length !== AES_IV_BYTES ||
    tag.length !== AES_TAG_BYTES ||
    iv.toString('base64url') !== ivPart ||
    tag.toString('base64url') !== tagPart ||
    ciphertext.toString('base64url') !== ctPart
  ) {
    throw new SecretDecryptionError('Invalid encrypted secret segment lengths or encoding');
  }

  const key = deriveAes256Key(masterKey);
  try {
    const decipher = createDecipheriv(AES_ALGORITHM, key, iv, { authTagLength: AES_TAG_BYTES });
    if (aad !== undefined) {
      decipher.setAAD(Buffer.from(aad, 'utf8'));
    }
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    throw new SecretDecryptionError('Failed to decrypt secret: authentication failed', {
      cause: err,
    });
  }
}

/**
 * Leave-blank-to-preserve helper for required encrypted secrets during account/provider edits.
 * If `incoming` is nullish or whitespace-only, preserves `existingEncrypted`; otherwise encrypts `incoming`.
 */
export function resolveUpdatedSecret(
  incoming: string | null | undefined,
  existingEncrypted: string | null | undefined,
  masterKey: string | Uint8Array,
  aad?: string,
): string {
  if (incoming === undefined || incoming === null || incoming.trim().length === 0) {
    if (existingEncrypted && existingEncrypted.length > 0) {
      return existingEncrypted;
    }
    throw new SecretRequiredError();
  }
  return encryptSecret(incoming, masterKey, aad);
}

/**
 * Leave-blank-to-preserve helper for optional encrypted secrets.
 * Preserves `existingEncrypted` when `incoming` is blank, or returns `null` if neither is present.
 */
export function resolveOptionalUpdatedSecret(
  incoming: string | null | undefined,
  existingEncrypted: string | null | undefined,
  masterKey: string | Uint8Array,
  aad?: string,
): string | null {
  if (incoming === undefined || incoming === null || incoming.trim().length === 0) {
    return existingEncrypted && existingEncrypted.length > 0 ? existingEncrypted : null;
  }
  return encryptSecret(incoming, masterKey, aad);
}

function scryptAsync(
  password: string,
  salt: Uint8Array,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
): Promise<Buffer> {
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>();
  scrypt(password, salt, keylen, options, (err, derivedKey) => {
    if (err) {
      reject(err);
      return;
    }
    resolve(derivedKey);
  });
  return promise;
}

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

/**
 * Hashes a password with Node/Bun `scrypt` and a 128-bit random salt.
 * Output format: `scrypt$N=<N>,r=<r>,p=<p>$<salt_b64url>$<hash_b64url>`.
 */
export async function hashPassword(password: string): Promise<string> {
  if (password.length === 0) {
    throw new Error('Password must not be empty');
  }
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$N=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

/**
 * Verifies a plaintext password against a stored `hashPassword` digest in constant time.
 */
export async function verifyPassword(password: string, encodedHash: string): Promise<boolean> {
  const parts = encodedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'scrypt') return false;

  const paramsPart = parts[1];
  const saltPart = parts[2];
  const hashPart = parts[3];
  if (
    !paramsPart ||
    !saltPart ||
    !hashPart ||
    !BASE64URL_RE.test(saltPart) ||
    !BASE64URL_RE.test(hashPart)
  ) {
    return false;
  }

  const paramMatch = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(paramsPart);
  if (!paramMatch) return false;

  const n = Number(paramMatch[1]);
  const r = Number(paramMatch[2]);
  const p = Number(paramMatch[3]);
  if (
    !Number.isSafeInteger(n) ||
    !isPowerOfTwo(n) ||
    n < SCRYPT_MIN_N ||
    n > SCRYPT_MAX_N ||
    !Number.isSafeInteger(r) ||
    r < 1 ||
    r > 32 ||
    !Number.isSafeInteger(p) ||
    p < 1 ||
    p > 16
  ) {
    return false;
  }

  const salt = Buffer.from(saltPart, 'base64url');
  const expected = Buffer.from(hashPart, 'base64url');
  if (
    salt.length < 8 ||
    salt.length > 64 ||
    expected.length < 16 ||
    expected.length > 128 ||
    salt.toString('base64url') !== saltPart ||
    expected.toString('base64url') !== hashPart
  ) {
    return false;
  }

  // Ensure derived parameters stay within memory budget before invoking scrypt.
  const estimatedMem = 128 * n * r;
  if (estimatedMem > SCRYPT_MAXMEM) return false;

  try {
    const derived = await scryptAsync(password, salt, expected.length, {
      N: n,
      r,
      p,
      maxmem: SCRYPT_MAXMEM,
    });
    return constantTimeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Generates a cryptographically strong random hex token (default 32 bytes = 64 hex chars).
 */
export function generateRandomHex(bytes = 32): string {
  if (!Number.isInteger(bytes) || bytes < 1) {
    throw new Error('Token byte length must be a positive integer');
  }
  return randomBytes(bytes).toString('hex');
}
