import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  MIN_BACKUP_PASSPHRASE_LENGTH,
  isStrongBackupPassphrase,
  type BackupErrorCode,
  type BackupSectionId,
} from '@mg/shared/contracts';
import { z } from 'zod';

const BACKUP_ENVELOPE_AAD = 'mg:backup:v1';
const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const AES_ALGORITHM = 'aes-256-gcm';
const AES_IV_BYTES = 12;
const AES_TAG_BYTES = 16;

export { MIN_BACKUP_PASSPHRASE_LENGTH };

export class BackupError extends Error {
  constructor(
    readonly code: BackupErrorCode,
    message: string,
    readonly httpStatus: 400 | 401 | 409 | 422 | 500 = 400,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'BackupError';
  }
}

export interface BackupArchiveData {
  appVersion: string;
  exportedAt: string;
  sections: Partial<Record<BackupSectionId, unknown>>;
}

const scryptParamsSchema = z.object({
  algo: z.literal('scrypt'),
  n: z.number().int().min(1024).max(131_072),
  r: z.number().int().min(1).max(32),
  p: z.number().int().min(1).max(16),
  salt: z.string().min(1),
});

const encryptedEnvelopeSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(BACKUP_VERSION),
  encrypted: z.literal(true),
  exportedAt: z.string().min(1),
  appVersion: z.string().min(1),
  kdf: scryptParamsSchema,
  cipher: z.literal(AES_ALGORITHM),
  iv: z.string().min(1),
  tag: z.string().min(1),
  ciphertext: z.string().min(1),
});

const plainEnvelopeSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(BACKUP_VERSION),
  encrypted: z.literal(false),
  exportedAt: z.string().min(1),
  appVersion: z.string().min(1),
  data: z.record(z.string(), z.unknown()),
});

export type EncryptedBackupEnvelope = z.infer<typeof encryptedEnvelopeSchema>;
export type PlainBackupEnvelope = z.infer<typeof plainEnvelopeSchema>;
export type BackupEnvelope = EncryptedBackupEnvelope | PlainBackupEnvelope;

function deriveKey(
  passphrase: string,
  salt: Uint8Array,
  params: { n: number; r: number; p: number },
): Promise<Buffer> {
  if (params.n <= 0 || (params.n & (params.n - 1)) !== 0) {
    return Promise.reject(new BackupError('invalid_backup', 'Invalid backup KDF parameter N', 400));
  }
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>();
  scrypt(
    passphrase,
    salt,
    SCRYPT_KEYLEN,
    { N: params.n, r: params.r, p: params.p, maxmem: SCRYPT_MAXMEM },
    (err, key) => {
      if (err) reject(err);
      else resolve(key);
    },
  );
  return promise;
}

export async function sealBackupEnvelope(
  data: BackupArchiveData,
  passphrase: string,
): Promise<EncryptedBackupEnvelope> {
  if (!isStrongBackupPassphrase(passphrase)) {
    throw new BackupError(
      'invalid_request',
      `Backup passphrase must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters and include uppercase, lowercase, digit, and special character`,
      400,
    );
  }
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const iv = randomBytes(AES_IV_BYTES);
  const key = await deriveKey(passphrase, salt, { n: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  const cipher = createCipheriv(AES_ALGORITHM, key, iv, { authTagLength: AES_TAG_BYTES });
  cipher.setAAD(Buffer.from(BACKUP_ENVELOPE_AAD, 'utf8'));
  const plaintext = Buffer.from(JSON.stringify(data.sections), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    encrypted: true,
    exportedAt: data.exportedAt,
    appVersion: data.appVersion,
    kdf: {
      algo: 'scrypt',
      n: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      salt: salt.toString('base64url'),
    },
    cipher: AES_ALGORITHM,
    iv: iv.toString('base64url'),
    tag: tag.toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
  };
}

export function parseBackupEnvelopeHeader(rawText: string): BackupEnvelope {
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText);
  } catch (err) {
    throw new BackupError('invalid_backup', 'Backup file is not valid JSON', 400, { cause: err });
  }
  if (typeof rawJson !== 'object' || rawJson === null) {
    throw new BackupError('invalid_backup', 'Backup file must be a JSON object', 400);
  }
  const record = rawJson as Record<string, unknown>;
  if (record.format !== BACKUP_FORMAT) {
    throw new BackupError('invalid_backup', 'Unrecognized backup file format', 400);
  }
  if (record.version !== BACKUP_VERSION) {
    throw new BackupError(
      'unsupported_version',
      `Unsupported backup version: ${String(record.version)}`,
      400,
    );
  }
  if (record.encrypted === true) {
    const parsed = encryptedEnvelopeSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new BackupError('invalid_backup', 'Corrupted encrypted backup envelope', 400);
    }
    return parsed.data;
  }
  if (record.encrypted === false) {
    const parsed = plainEnvelopeSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new BackupError('invalid_backup', 'Corrupted backup envelope', 400);
    }
    return parsed.data;
  }
  throw new BackupError('invalid_backup', 'Invalid backup encryption flag', 400);
}

export async function openBackupEnvelope(
  rawText: string,
  passphrase: string | undefined,
): Promise<{
  envelope: BackupEnvelope;
  sections: Partial<Record<BackupSectionId, unknown>>;
}> {
  const envelope = parseBackupEnvelopeHeader(rawText);
  if (!envelope.encrypted) {
    return {
      envelope,
      sections: envelope.data,
    };
  }
  if (!passphrase) {
    throw new BackupError(
      'passphrase_required',
      'Passphrase is required to decrypt this backup file',
      401,
    );
  }
  const salt = Buffer.from(envelope.kdf.salt, 'base64url');
  const iv = Buffer.from(envelope.iv, 'base64url');
  const tag = Buffer.from(envelope.tag, 'base64url');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64url');
  if (salt.length < 8 || iv.length !== AES_IV_BYTES || tag.length !== AES_TAG_BYTES) {
    throw new BackupError('invalid_backup', 'Malformed encrypted backup parameters', 400);
  }
  const key = await deriveKey(passphrase, salt, {
    n: envelope.kdf.n,
    r: envelope.kdf.r,
    p: envelope.kdf.p,
  });
  let plaintext: Buffer;
  try {
    const decipher = createDecipheriv(AES_ALGORITHM, key, iv, { authTagLength: AES_TAG_BYTES });
    decipher.setAAD(Buffer.from(BACKUP_ENVELOPE_AAD, 'utf8'));
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (err) {
    throw new BackupError(
      'invalid_passphrase',
      'Incorrect backup passphrase or corrupted file',
      401,
      {
        cause: err,
      },
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext.toString('utf8'));
  } catch (err) {
    throw new BackupError('invalid_backup', 'Decrypted backup payload is not valid JSON', 400, {
      cause: err,
    });
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new BackupError('invalid_backup', 'Decrypted backup payload must be an object', 400);
  }
  return {
    envelope,
    sections: parsed,
  };
}
