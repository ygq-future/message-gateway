import { describe, expect, it } from 'bun:test';
import {
  attachRequestRemoteIp,
  BodyTooLargeError,
  generateTotpCode,
  parseTrustedProxyIps,
  readBodyWithLimit,
  registerAdminAuthRoutes,
  resolveClientIp,
  verifyTotpCode,
  createSessionAuthMiddleware,
} from '@mg/shared';
import { Hono } from 'hono';
import {
  AUTH_MFA_SETTING_KEY,
  clearPersistedAuthLockouts,
  createHubAuthSecurity,
  resetPersistedAdminMfa,
} from '../src/auth-security';
import { openWebhookHubDatabase } from '../src/db';
import { readSetting } from '../src/settings';

const BASE_NOW_MS = 1_700_000_000_000;

function makeTestApp(options: {
  encryptKey?: string;
  sessionSecret?: string;
  password?: string;
  now?: () => number;
  trustedProxies?: readonly string[];
  onAlert?: () => void;
}) {
  const db = openWebhookHubDatabase(':memory:');
  const encryptKey = options.encryptKey ?? 'test-encrypt-key-with-plenty-of-entropy-123456';
  const sessionSecret = options.sessionSecret ?? 'test-session-secret-with-plenty-of-entropy-1234';
  const password = options.password ?? 'CorrectHorseBattery1!';
  const now = options.now ?? (() => BASE_NOW_MS);
  const authSecurity = createHubAuthSecurity(db, encryptKey, { now });

  const app = new Hono();
  const provider = {
    mode: 'production' as const,
    sessionSecret,
    needsPasswordSetup: false,
    verifyAdminPassword: (candidate: string) => Promise.resolve(candidate === password),
  };
  registerAdminAuthRoutes(app, {
    provider,
    sessionSecret: () => sessionSecret,
    now,
    authStore: authSecurity.authStore,
    twoFactorStore: authSecurity.twoFactorStore,
    trustedProxies: options.trustedProxies,
    onBruteForceAlert: options.onAlert,
  });
  app.use(
    '/api/private/*',
    createSessionAuthMiddleware({
      secret: () => sessionSecret,
      now,
      getSessionEpoch: () => authSecurity.authStore.getSessionEpoch(),
    }),
  );
  app.get('/api/private/ping', (c) => c.json({ ok: true }));

  return { db, app, authSecurity, password };
}

function cookiePair(setCookie: string | null, name: string): string {
  if (!setCookie) return '';
  for (const part of setCookie.split(/,(?=\s*[A-Za-z0-9_.-]+=)/)) {
    const trimmed = part.trim().split(';')[0] ?? '';
    if (trimmed.startsWith(`${name}=`)) return trimmed;
  }
  return '';
}

function reqJson(
  app: Hono,
  url: string,
  method: string,
  body?: unknown,
  opts?: { cookie?: string; peerIp?: string; xff?: string },
) {
  const req = new Request(`http://localhost${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(opts?.cookie ? { cookie: opts.cookie } : {}),
      ...(opts?.xff ? { 'x-forwarded-for': opts.xff } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (opts?.peerIp) attachRequestRemoteIp(req, opts.peerIp);
  return app.request(req);
}

describe('auth security: trusted proxy, body limit, anti-brute-force, session revocation, and 2FA', () => {
  it('resolves client IP safely against spoofed forwarding headers', () => {
    const trusted = parseTrustedProxyIps('10.0.0.0/8, 127.0.0.1');

    const directUntrusted = new Request('http://localhost/', {
      headers: { 'x-forwarded-for': '203.0.113.5' },
    });
    attachRequestRemoteIp(directUntrusted, '198.51.100.7');
    expect(resolveClientIp(directUntrusted, trusted)).toBe('198.51.100.7');

    const viaTrustedProxy = new Request('http://localhost/', {
      headers: { 'x-forwarded-for': '192.0.2.1, 203.0.113.9, 10.1.2.3' },
    });
    attachRequestRemoteIp(viaTrustedProxy, '127.0.0.1');
    expect(resolveClientIp(viaTrustedProxy, trusted)).toBe('203.0.113.9');
  });

  it('rejects oversized streaming and Content-Length bodies via readBodyWithLimit', async () => {
    const bigHeader = new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-length': '500' },
      body: 'small',
    });
    let headerErr: unknown;
    try {
      await readBodyWithLimit(bigHeader, 100);
    } catch (err) {
      headerErr = err;
    }
    expect(headerErr).toBeInstanceOf(BodyTooLargeError);

    const streamReq = new Request('http://localhost/', {
      method: 'POST',
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(60));
          controller.enqueue(new Uint8Array(60));
          controller.close();
        },
      }),
    });
    let streamErr: unknown;
    try {
      await readBodyWithLimit(streamReq, 100);
    } catch (err) {
      streamErr = err;
    }
    expect(streamErr).toBeInstanceOf(BodyTooLargeError);
  });

  it('locks out offending IPs with exponential backoff without locking out other IPs', async () => {
    const nowMs = BASE_NOW_MS;
    let alerts = 0;
    const { db, app } = makeTestApp({ now: () => nowMs, onAlert: () => void (alerts += 1) });
    try {
      for (let i = 0; i < 4; i += 1) {
        const res = await reqJson(
          app,
          '/api/auth/login',
          'POST',
          { password: 'wrong' },
          { peerIp: '198.51.100.10' },
        );
        expect(res.status).toBe(401);
      }

      const locked = await reqJson(
        app,
        '/api/auth/login',
        'POST',
        { password: 'wrong' },
        { peerIp: '198.51.100.10' },
      );
      expect(locked.status).toBe(429);
      expect(locked.headers.get('retry-after')).toBe('30');
      expect(alerts).toBe(1);

      // Legitimate admin from another IP is NOT locked out (no global self-DoS).
      const otherIp = await reqJson(
        app,
        '/api/auth/login',
        'POST',
        { password: 'CorrectHorseBattery1!' },
        { peerIp: '203.0.113.20' },
      );
      expect(otherIp.status).toBe(200);

      // CLI unlock clears persisted lockout immediately.
      clearPersistedAuthLockouts(db, nowMs);
      const afterUnlock = await reqJson(
        app,
        '/api/auth/login',
        'POST',
        { password: 'CorrectHorseBattery1!' },
        { peerIp: '198.51.100.10' },
      );
      expect(afterUnlock.status).toBe(200);
    } finally {
      db.close();
    }
  });

  it('enforces full TOTP 2FA lifecycle, replay guard, recovery codes, and session epoch revocation', async () => {
    let nowMs = BASE_NOW_MS;
    const { db, app, password } = makeTestApp({ now: () => nowMs });
    try {
      // Login initially without 2FA.
      const login1 = await reqJson(app, '/api/auth/login', 'POST', { password });
      expect(login1.status).toBe(200);
      const sessionCookie1 = cookiePair(login1.headers.get('set-cookie'), 'mg_session');
      expect(sessionCookie1).toContain('mg_session=');

      // Start 2FA setup.
      const setup = await reqJson(
        app,
        '/api/auth/2fa/setup',
        'POST',
        { currentPassword: password },
        { cookie: sessionCookie1 },
      );
      expect(setup.status).toBe(200);
      const setupJson = (await setup.json()) as { secret: string; otpauthUri: string };
      expect(setupJson.otpauthUri).toContain('otpauth://totp/');

      // Confirm setup with valid TOTP.
      const firstTotp = generateTotpCode(setupJson.secret, nowMs);
      const confirm = await reqJson(
        app,
        '/api/auth/2fa/confirm',
        'POST',
        { code: firstTotp },
        { cookie: sessionCookie1 },
      );
      expect(confirm.status).toBe(200);
      const confirmJson = (await confirm.json()) as { recoveryCodes: string[] };
      expect(confirmJson.recoveryCodes).toHaveLength(8);
      const sessionCookie2 = cookiePair(confirm.headers.get('set-cookie'), 'mg_session');

      // Enabling 2FA bumped sessionEpoch, revoking the old session immediately.
      expect(
        (await reqJson(app, '/api/private/ping', 'GET', undefined, { cookie: sessionCookie1 }))
          .status,
      ).toBe(401);
      expect(
        (await reqJson(app, '/api/private/ping', 'GET', undefined, { cookie: sessionCookie2 }))
          .status,
      ).toBe(200);

      // Secret persisted encrypted, never plaintext.
      const persisted = readSetting(db, AUTH_MFA_SETTING_KEY) as { secretEnc?: string };
      expect(persisted.secretEnc).toBeTruthy();
      expect(persisted.secretEnc).not.toContain(setupJson.secret);

      // New login requires 2FA challenge; challenge cookie cannot access private routes.
      const login2 = await reqJson(app, '/api/auth/login', 'POST', { password });
      expect(login2.status).toBe(200);
      expect(await login2.json()).toEqual({ ok: true, mfaRequired: true });
      const mfaCookie = cookiePair(login2.headers.get('set-cookie'), 'mg_session_mfa');
      expect(mfaCookie).toContain('mg_session_mfa=');
      expect(
        (await reqJson(app, '/api/private/ping', 'GET', undefined, { cookie: mfaCookie })).status,
      ).toBe(401);

      // Replaying the same TOTP step used during confirm is rejected.
      const replay = await reqJson(
        app,
        '/api/auth/2fa/verify',
        'POST',
        { code: firstTotp },
        { cookie: mfaCookie },
      );
      expect(replay.status).toBe(401);

      // Advance one 30s window and verify fresh TOTP succeeds.
      nowMs += 30_000;
      const nextTotp = generateTotpCode(setupJson.secret, nowMs);
      const verifyOk = await reqJson(
        app,
        '/api/auth/2fa/verify',
        'POST',
        { code: nextTotp },
        { cookie: mfaCookie },
      );
      expect(verifyOk.status).toBe(200);
      const sessionCookie3 = cookiePair(verifyOk.headers.get('set-cookie'), 'mg_session');
      expect(
        (await reqJson(app, '/api/private/ping', 'GET', undefined, { cookie: sessionCookie3 }))
          .status,
      ).toBe(200);

      // Recovery code works exactly once.
      const recovery = confirmJson.recoveryCodes[0]!;
      const login3 = await reqJson(app, '/api/auth/login', 'POST', { password });
      const mfaCookie3 = cookiePair(login3.headers.get('set-cookie'), 'mg_session_mfa');
      const recOk = await reqJson(
        app,
        '/api/auth/2fa/verify',
        'POST',
        { code: recovery },
        { cookie: mfaCookie3 },
      );
      expect(recOk.status).toBe(200);
      expect(await recOk.json()).toMatchObject({
        ok: true,
        usedRecoveryCode: true,
        remainingRecoveryCodes: 7,
      });

      const login4 = await reqJson(app, '/api/auth/login', 'POST', { password });
      const mfaCookie4 = cookiePair(login4.headers.get('set-cookie'), 'mg_session_mfa');
      const recReuse = await reqJson(
        app,
        '/api/auth/2fa/verify',
        'POST',
        { code: recovery },
        { cookie: mfaCookie4 },
      );
      expect(recReuse.status).toBe(401);

      // logout-all revokes active session immediately.
      const logoutAll = await reqJson(app, '/api/auth/logout-all', 'POST', undefined, {
        cookie: sessionCookie3,
      });
      expect(logoutAll.status).toBe(200);
      expect(
        (await reqJson(app, '/api/private/ping', 'GET', undefined, { cookie: sessionCookie3 }))
          .status,
      ).toBe(401);

      // CLI emergency reset disables 2FA and bumps epoch.
      expect(resetPersistedAdminMfa(db, nowMs)).toBeGreaterThan(0);
      const login5 = await reqJson(app, '/api/auth/login', 'POST', { password });
      expect(await login5.json()).toEqual({ ok: true });

      // Direct unit sanity check for verifyTotpCode skew handling.
      const skewed = verifyTotpCode(
        setupJson.secret,
        generateTotpCode(setupJson.secret, nowMs + 29_000),
        {
          nowMs,
        },
      );
      expect(skewed.ok).toBe(true);
    } finally {
      db.close();
    }
  });
});
