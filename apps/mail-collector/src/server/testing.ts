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
    ...options,
  });
}

export function createTestApp(runtime: MailCollectorRuntime): Hono {
  return createMailCollectorApp(runtime, { distRoot: ':memory:' });
}

/** Auth lives on the single hub admin app; module test apps run unauthenticated. */
export function loginAsAdmin(_app: Hono): Promise<string> {
  return Promise.resolve('');
}
