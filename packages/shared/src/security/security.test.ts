import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import { Hono } from 'hono';
import {
  SecretDecryptionError,
  SecretRequiredError,
  computeInboundHmac,
  constantTimeEqual,
  createSessionAuthMiddleware,
  decryptSecret,
  encryptSecret,
  getAdminSession,
  hashPassword,
  issueSessionToken,
  loadRuntimeSecrets,
  registerAdminAuthRoutes,
  resolveOptionalUpdatedSecret,
  resolveUpdatedSecret,
  signSessionToken,
  verifyInboundHmac,
  verifyPassword,
  verifySessionToken,
} from '../index';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mg-shared-sec-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('@mg/shared AES-256-GCM & scrypt crypto primitives', () => {
  const masterKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  it('encrypts and decrypts secrets with unique IVs per call and iv.tag.ciphertext wire format', () => {
    const plaintext = 'sk-live-中文密钥-998877';
    const c1 = encryptSecret(plaintext, masterKey);
    const c2 = encryptSecret(plaintext, masterKey);

    expect(c1).not.toBe(c2);
    const parts1 = c1.split('.');
    const parts2 = c2.split('.');
    expect(parts1).toHaveLength(3);
    expect(parts2).toHaveLength(3);
    expect(parts1[0]).not.toBe(parts2[0]);

    expect(decryptSecret(c1, masterKey)).toBe(plaintext);
    expect(decryptSecret(c2, masterKey)).toBe(plaintext);
    expect(decryptSecret(encryptSecret('', masterKey), masterKey)).toBe('');
  });

  it('rejects tampered ciphertext, tampered auth tag, tampered IV, wrong key, and wrong AAD', () => {
    const encrypted = encryptSecret('top-secret-token', masterKey, 'account:42');
    const [iv, tag, ct] = encrypted.split('.');
    if (!iv || !tag || !ct) throw new Error('Expected 3 segments');

    const flipFirstChar = (value: string): string =>
      `${value[0] === 'A' ? 'B' : 'A'}${value.slice(1)}`;

    expect(() =>
      decryptSecret(`${iv}.${tag}.${flipFirstChar(ct)}`, masterKey, 'account:42'),
    ).toThrow(SecretDecryptionError);
    expect(() =>
      decryptSecret(`${iv}.${flipFirstChar(tag)}.${ct}`, masterKey, 'account:42'),
    ).toThrow(SecretDecryptionError);
    expect(() =>
      decryptSecret(`${flipFirstChar(iv)}.${tag}.${ct}`, masterKey, 'account:42'),
    ).toThrow(SecretDecryptionError);
    expect(() => decryptSecret(encrypted, 'wrong-master-key', 'account:42')).toThrow(
      SecretDecryptionError,
    );
    expect(() => decryptSecret(encrypted, masterKey, 'account:99')).toThrow(SecretDecryptionError);
    expect(() => decryptSecret('malformed.onlytwo', masterKey)).toThrow(SecretDecryptionError);
  });

  it('preserves existing encrypted secret when incoming update is left blank', () => {
    const initial = encryptSecret('imap-app-pass-1', masterKey);

    expect(resolveUpdatedSecret('', initial, masterKey)).toBe(initial);
    expect(resolveUpdatedSecret('   ', initial, masterKey)).toBe(initial);
    expect(resolveUpdatedSecret(undefined, initial, masterKey)).toBe(initial);
    expect(resolveUpdatedSecret(null, initial, masterKey)).toBe(initial);

    const rotated = resolveUpdatedSecret('imap-app-pass-2', initial, masterKey);
    expect(rotated).not.toBe(initial);
    expect(decryptSecret(rotated, masterKey)).toBe('imap-app-pass-2');

    expect(() => resolveUpdatedSecret('', null, masterKey)).toThrow(SecretRequiredError);
    expect(resolveOptionalUpdatedSecret('', null, masterKey)).toBeNull();
    expect(resolveOptionalUpdatedSecret('', initial, masterKey)).toBe(initial);
  });

  it('hashes passwords with unique scrypt salts and verifies in constant time', async () => {
    const hashA = await hashPassword('CorrectHorseBattery99');
    const hashB = await hashPassword('CorrectHorseBattery99');

    expect(hashA).toStartWith('scrypt$N=16384,r=8,p=1$');
    expect(hashA).not.toBe(hashB);
    expect(await verifyPassword('CorrectHorseBattery99', hashA)).toBe(true);
    expect(await verifyPassword('WrongPassword', hashA)).toBe(false);
    expect(await verifyPassword('CorrectHorseBattery99', 'scrypt$bad$format')).toBe(false);
  });

  it('performs constant-time equality across equal and unequal inputs', () => {
    expect(constantTimeEqual('abc123', 'abc123')).toBe(true);
    expect(constantTimeEqual('abc123', 'abc124')).toBe(false);
    expect(constantTimeEqual('short', 'much-longer-string')).toBe(false);
    expect(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
  });
});

describe('@mg/shared universal inbound HMAC verifier', () => {
  const secret = 'webhook-hmac-signing-secret';
  const rawBody = '{"from":"+8613800138000","text":"Code 123456"}';

  it('verifies valid raw-body signatures across sha256, sha1, and sha512 (hex, base64, and prefix)', () => {
    for (const algorithm of ['sha256', 'sha1', 'sha512'] as const) {
      const expectedHex = createHmac(algorithm, secret).update(rawBody).digest('hex');
      const expectedB64 = createHmac(algorithm, secret).update(rawBody).digest('base64');

      expect(
        verifyInboundHmac({
          secret,
          algorithm,
          encoding: 'hex',
          payloadMode: 'raw-body',
          rawBody,
          signature: expectedHex.toUpperCase(),
        }),
      ).toEqual({ ok: true, algorithm });

      expect(
        verifyInboundHmac({
          secret,
          algorithm,
          encoding: 'base64',
          payloadMode: 'raw-body',
          rawBody,
          signature: expectedB64,
        }),
      ).toEqual({ ok: true, algorithm });

      const prefix = `${algorithm}=`;
      expect(
        verifyInboundHmac({
          secret,
          algorithm,
          encoding: 'hex',
          signaturePrefix: prefix,
          payloadMode: 'raw-body',
          rawBody,
          headers: { 'X-Hub-Signature': `${prefix}${expectedHex}` },
          signatureHeader: 'x-hub-signature',
        }),
      ).toEqual({ ok: true, algorithm });
    }
  });

  it('rejects wrong signatures and missing required prefixes', () => {
    const validHex = createHmac('sha256', secret).update(rawBody).digest('hex');
    const badPrefix = verifyInboundHmac({
      secret,
      algorithm: 'sha256',
      encoding: 'hex',
      signaturePrefix: 'sha256=',
      payloadMode: 'raw-body',
      rawBody,
      signature: validHex,
    });
    expect(badPrefix.ok).toBe(false);
    if (!badPrefix.ok) expect(badPrefix.reason).toBe('invalid_prefix');

    const wrongSig = verifyInboundHmac({
      secret,
      algorithm: 'sha256',
      encoding: 'hex',
      payloadMode: 'raw-body',
      rawBody,
      signature: '0'.repeat(64),
    });
    expect(wrongSig.ok).toBe(false);
    if (!wrongSig.ok) expect(wrongSig.reason).toBe('signature_mismatch');
  });

  it('verifies raw-body+ts within anti-replay window and rejects expired or far-future timestamps', () => {
    const nowMs = Date.UTC(2026, 11, 10, 12, 0, 0);
    const validTsSec = Math.floor((nowMs - 120_000) / 1000);
    const sig = createHmac('sha256', secret).update(`${rawBody}.${validTsSec}`).digest('hex');

    const okResult = verifyInboundHmac({
      secret,
      algorithm: 'sha256',
      encoding: 'hex',
      payloadMode: 'raw-body+ts',
      rawBody,
      headers: {
        'X-Timestamp': String(validTsSec),
        'X-Signature': sig,
      },
      timestampHeader: 'x-timestamp',
      signatureHeader: 'x-signature',
      toleranceSeconds: 300,
      now: nowMs,
    });
    expect(okResult).toEqual({
      ok: true,
      algorithm: 'sha256',
      timestampMs: validTsSec * 1000,
    });

    const expiredTsSec = Math.floor((nowMs - 301_000) / 1000);
    const expiredSig = computeInboundHmac({
      secret,
      algorithm: 'sha256',
      payloadMode: 'raw-body+ts',
      rawBody,
      timestamp: expiredTsSec,
    });
    const expiredResult = verifyInboundHmac({
      secret,
      algorithm: 'sha256',
      payloadMode: 'raw-body+ts',
      rawBody,
      timestamp: expiredTsSec,
      signature: expiredSig,
      toleranceSeconds: 300,
      now: nowMs,
    });
    expect(expiredResult.ok).toBe(false);
    if (!expiredResult.ok) expect(expiredResult.reason).toBe('timestamp_expired');

    const futureTsMs = nowMs + 600_000;
    const futureSig = computeInboundHmac({
      secret,
      algorithm: 'sha256',
      payloadMode: 'raw-body+ts',
      rawBody,
      timestamp: futureTsMs,
    });
    const futureResult = verifyInboundHmac({
      secret,
      algorithm: 'sha256',
      payloadMode: 'raw-body+ts',
      rawBody,
      timestamp: futureTsMs,
      signature: futureSig,
      toleranceSeconds: 300,
      now: nowMs,
    });
    expect(futureResult.ok).toBe(false);
    if (!futureResult.ok) expect(futureResult.reason).toBe('timestamp_future');
  });

  it('supports query and header payload modes', () => {
    const querySig = createHmac('sha256', secret).update('a=1&b=hello').digest('hex');
    const queryRes = verifyInboundHmac({
      secret,
      algorithm: 'sha256',
      payloadMode: 'query',
      query: `b=hello&sig=${querySig}&a=1`,
      signatureQueryParam: 'sig',
    });
    expect(queryRes).toEqual({ ok: true, algorithm: 'sha256' });

    const headerPayload = 'event-id-999:nonce-42';
    const headerSig = createHmac('sha512', secret).update(headerPayload).digest('base64');
    const headerRes = verifyInboundHmac({
      secret,
      algorithm: 'sha512',
      encoding: 'base64',
      payloadMode: 'header',
      headers: {
        'X-Payload': headerPayload,
        'X-Sig': headerSig,
      },
      payloadHeaderName: 'x-payload',
      signatureHeader: 'x-sig',
    });
    expect(headerRes).toEqual({ ok: true, algorithm: 'sha512' });
  });

  it('enforces requireTimestamp and ISO-8601 timestamps on raw-body mode', () => {
    const nowMs = Date.UTC(2026, 11, 10, 12, 0, 0);
    const sig = createHmac('sha256', secret).update(rawBody).digest('hex');

    const missingTs = verifyInboundHmac({
      secret,
      algorithm: 'sha256',
      payloadMode: 'raw-body',
      rawBody,
      signature: sig,
      requireTimestamp: true,
      timestampUnit: 'iso',
      now: nowMs,
    });
    expect(missingTs.ok).toBe(false);
    if (!missingTs.ok) expect(missingTs.reason).toBe('timestamp_missing');

    const validIso = verifyInboundHmac({
      secret,
      algorithm: 'sha256',
      payloadMode: 'raw-body',
      rawBody,
      signature: sig,
      requireTimestamp: true,
      timestampUnit: 'iso',
      timestamp: '2026-12-10T11:57:00Z',
      toleranceSeconds: 300,
      now: nowMs,
    });
    expect(validIso).toEqual({
      ok: true,
      algorithm: 'sha256',
      timestampMs: Date.UTC(2026, 11, 10, 11, 57, 0),
    });
  });

  it('skips timestamp enforcement when requireTimestamp is false even if timestampHeader is configured', () => {
    const sig = createHmac('sha256', secret).update(rawBody).digest('hex');
    const res = verifyInboundHmac({
      secret,
      algorithm: 'sha256',
      payloadMode: 'raw-body',
      rawBody,
      headers: { 'x-signature': sig },
      signatureHeader: 'x-signature',
      timestampHeader: 'x-timestamp',
      requireTimestamp: false,
    });
    expect(res).toEqual({ ok: true, algorithm: 'sha256' });
  });

  it('supports empty timestampSeparator in raw-body+ts mode for both join orders', () => {
    const nowMs = Date.UTC(2026, 11, 10, 12, 0, 0);
    const ts = String(Math.floor(nowMs / 1000));

    const bodyFirstSig = createHmac('sha256', secret).update(`${rawBody}${ts}`).digest('hex');
    expect(
      computeInboundHmac({
        secret,
        algorithm: 'sha256',
        payloadMode: 'raw-body+ts',
        rawBody,
        timestamp: ts,
        timestampOrder: 'body-first',
        timestampSeparator: '',
      }),
    ).toBe(bodyFirstSig);
    expect(
      verifyInboundHmac({
        secret,
        algorithm: 'sha256',
        payloadMode: 'raw-body+ts',
        rawBody,
        timestamp: ts,
        signature: bodyFirstSig,
        timestampOrder: 'body-first',
        timestampSeparator: '',
        now: nowMs,
      }),
    ).toEqual({ ok: true, algorithm: 'sha256', timestampMs: Number(ts) * 1000 });

    const tsFirstSig = createHmac('sha256', secret).update(`${ts}${rawBody}`).digest('hex');
    expect(
      verifyInboundHmac({
        secret,
        algorithm: 'sha256',
        payloadMode: 'raw-body+ts',
        rawBody,
        timestamp: ts,
        signature: tsFirstSig,
        timestampOrder: 'ts-first',
        timestampSeparator: '',
        now: nowMs,
      }),
    ).toEqual({ ok: true, algorithm: 'sha256', timestampMs: Number(ts) * 1000 });
  });
});

describe('@mg/shared Cookie session middleware + Admin Auth routes', () => {
  it('accepts valid signed session cookies and rejects forged or expired cookies with 401', async () => {
    const sessionSecret = 'super-strong-session-signing-key-0123456789';
    let currentNowMs = Date.UTC(2026, 11, 10, 10, 0, 0);

    const app = new Hono();
    app.use(
      '/api/protected/*',
      createSessionAuthMiddleware({
        secret: sessionSecret,
        now: () => currentNowMs,
      }),
    );
    app.get('/api/protected/ping', (c) => c.json({ ok: true, sub: getAdminSession(c)?.sub }));

    const { token } = issueSessionToken(sessionSecret, {
      ttlSeconds: 60,
      nowMs: currentNowMs,
    });

    const missing = await app.request('/api/protected/ping');
    expect(missing.status).toBe(401);

    const valid = await app.request('/api/protected/ping', {
      headers: { Cookie: `mg_session=${token}` },
    });
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({ ok: true, sub: 'admin' });

    const forged = signSessionToken(
      {
        sub: 'admin',
        iat: Math.floor(currentNowMs / 1000),
        exp: Math.floor(currentNowMs / 1000) + 60,
      },
      'attacker-secret',
    );
    const forgedRes = await app.request('/api/protected/ping', {
      headers: { Cookie: `mg_session=${forged}` },
    });
    expect(forgedRes.status).toBe(401);

    const [payloadPart, sigPart] = token.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({ sub: 'superadmin', iat: 1, exp: 9_999_999_999 }),
      'utf8',
    ).toString('base64url');
    expect(
      verifySessionToken(`${tamperedPayload}.${sigPart}`, sessionSecret, currentNowMs),
    ).toEqual({
      ok: false,
      reason: 'invalid_signature',
    });
    expect(payloadPart).toBeTruthy();

    currentNowMs += 61_000;
    const expiredRes = await app.request('/api/protected/ping', {
      headers: { Cookie: `mg_session=${token}` },
    });
    expect(expiredRes.status).toBe(401);
  });

  it('supports end-to-end local first-run setup, login, logout, and password change routes', async () => {
    const dataDir = createTempDir();
    const secrets = loadRuntimeSecrets({ localMode: true, dataDir, env: {} });
    const app = new Hono();

    registerAdminAuthRoutes(app, { provider: secrets });
    app.use('/api/private/*', createSessionAuthMiddleware({ secret: () => secrets.sessionSecret }));
    app.get('/api/private/data', (c) => c.json({ ok: true }));

    const status1 = await app.request('/api/auth/status');
    expect(await status1.json()).toEqual({
      ok: true,
      authenticated: false,
      needsPasswordSetup: true,
      mode: 'local',
      mfaRequired: false,
    });

    const loginBeforeSetup = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'InitialAdminPass1!' }),
    });
    expect(loginBeforeSetup.status).toBe(409);

    const setupRes = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'InitialAdminPass1!' }),
    });
    expect(setupRes.status).toBe(200);
    const setCookieHeader = setupRes.headers.get('set-cookie') ?? '';
    expect(setCookieHeader).toContain('mg_session=');
    expect(setCookieHeader).toContain('HttpOnly');
    expect(setCookieHeader).toContain('SameSite=Lax');

    const sessionCookie = setCookieHeader.split(';')[0] ?? '';

    const secondSetup = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'AnotherPassword1!' }),
    });
    expect(secondSetup.status).toBe(409);

    const privateRes = await app.request('/api/private/data', {
      headers: { Cookie: sessionCookie },
    });
    expect(privateRes.status).toBe(200);

    const changeWrong = await app.request('/api/auth/change-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({
        currentPassword: 'WrongCurrentPassword',
        newPassword: 'RotatedAdminPass2!',
      }),
    });
    expect(changeWrong.status).toBe(401);

    const changeOk = await app.request('/api/auth/change-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({
        currentPassword: 'InitialAdminPass1!',
        newPassword: 'RotatedAdminPass2!',
      }),
    });
    expect(changeOk.status).toBe(200);

    const oldLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'InitialAdminPass1!' }),
    });
    expect(oldLogin.status).toBe(401);

    const newLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'RotatedAdminPass2!' }),
    });
    expect(newLogin.status).toBe(200);

    const logoutRes = await app.request('/api/auth/logout', { method: 'POST' });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('prevents concurrent first-run setup races by rejecting competing setup requests with 409', async () => {
    const dataDir = createTempDir();
    const secrets = loadRuntimeSecrets({ localMode: true, dataDir, env: {} });
    const app = new Hono();
    registerAdminAuthRoutes(app, { provider: secrets });

    const [res1, res2] = await Promise.all([
      app.request('/api/auth/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'FirstWinnerPass1!' }),
      }),
      app.request('/api/auth/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'SecondLoserPass2!' }),
      }),
    ]);

    expect([res1.status, res2.status].sort((a, b) => a - b)).toEqual([200, 409]);
    const winnerPassword = res1.status === 200 ? 'FirstWinnerPass1!' : 'SecondLoserPass2!';
    const loserPassword = res1.status === 200 ? 'SecondLoserPass2!' : 'FirstWinnerPass1!';
    expect(await secrets.verifyAdminPassword(winnerPassword)).toBe(true);
    expect(await secrets.verifyAdminPassword(loserPassword)).toBe(false);
  });
});
