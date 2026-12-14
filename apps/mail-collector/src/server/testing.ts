import type { RuntimeSecrets } from '@mg/shared';
import type { Hono } from 'hono';
import { createMailCollectorApp } from './index';
import {
  createMailCollectorRuntime,
  type CreateMailCollectorRuntimeOptions,
  type MailCollectorRuntime,
} from './runtime';

export const TEST_SESSION_SECRET = 's'.repeat(64);
export const TEST_ENCRYPT_KEY = 'e'.repeat(64);
export const TEST_INTERNAL_TOKEN = 't'.repeat(64);
export const TEST_ADMIN_PASSWORD = 'password';

export function createTestSecrets(): RuntimeSecrets {
  return {
    mode: 'local',
    dataDir: ':memory:',
    secretsFilePath: null,
    sessionSecret: TEST_SESSION_SECRET,
    encryptKey: TEST_ENCRYPT_KEY,
    internalApiToken: TEST_INTERNAL_TOKEN,
    needsPasswordSetup: false,
    verifyAdminPassword: (candidate: string) => Promise.resolve(candidate === TEST_ADMIN_PASSWORD),
  };
}

export function createTestRuntime(
  options?: Omit<CreateMailCollectorRuntimeOptions, 'secrets'>,
): MailCollectorRuntime {
  return createMailCollectorRuntime({
    dbPath: ':memory:',
    secrets: createTestSecrets(),
    resolvePeer: () => undefined,
    ...options,
  });
}

export function createTestApp(runtime: MailCollectorRuntime): Hono {
  return createMailCollectorApp(runtime, { distRoot: ':memory:' });
}

export async function loginAsAdmin(app: Hono): Promise<string> {
  const res = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
  });
  if (res.status !== 200) throw new Error(`Admin login failed with status ${res.status}`);
  const setCookie = res.headers.get('set-cookie') ?? '';
  return setCookie.split(';')[0] ?? '';
}
