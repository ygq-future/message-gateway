import { issueSessionToken, type RuntimeSecrets } from '@mg/shared';
import type { Hono } from 'hono';
import { createWebhookHubAdminApp, createWebhookHubPublicApp } from './index';
import type { FetchLike } from './ai/types';
import {
  createWebhookHubRuntime,
  type WebhookHubEventSink,
  type WebhookHubRuntime,
} from './runtime';
import { createSourceSchema, type SourceConfig } from './sources/config';
import { createSource } from './sources/repository';

const TEST_SESSION_SECRET = 's'.repeat(64);
export const TEST_ENCRYPT_KEY = 'e'.repeat(64);
export const TEST_INTERNAL_TOKEN = 't'.repeat(64);

function createTestSecrets(): RuntimeSecrets {
  return {
    mode: 'local',
    dataDir: ':memory:',
    secretsFilePath: null,
    sessionSecret: TEST_SESSION_SECRET,
    encryptKey: TEST_ENCRYPT_KEY,
    internalApiToken: TEST_INTERNAL_TOKEN,
    needsPasswordSetup: false,
    verifyAdminPassword: (candidate: string) => Promise.resolve(candidate === 'password'),
  };
}

export interface TestRuntimeOptions {
  now?: () => number;
  onEvent?: WebhookHubEventSink;
  fetchImpl?: FetchLike;
  gatewayBaseUrl?: string;
  disableAuditRetention?: boolean;
}

export function createTestRuntime(options?: TestRuntimeOptions): WebhookHubRuntime {
  return createWebhookHubRuntime({
    dbPath: ':memory:',
    secrets: createTestSecrets(),
    now: options?.now,
    onEvent: options?.onEvent,
    fetchImpl: options?.fetchImpl,
    gatewayBaseUrl: options?.gatewayBaseUrl ?? 'http://gateway.test',
    disableAuditRetention: options?.disableAuditRetention ?? true,
  });
}

export function seedSource(
  runtime: WebhookHubRuntime,
  input: unknown,
  nowMs = runtime.now(),
): SourceConfig {
  return createSource(
    runtime.db,
    createSourceSchema.parse(input),
    runtime.secrets.encryptKey,
    nowMs,
  );
}

export function createTestPublicApp(runtime: WebhookHubRuntime): Hono {
  return createWebhookHubPublicApp(runtime);
}

export function createTestAdminApp(runtime: WebhookHubRuntime): Hono {
  return createWebhookHubAdminApp(runtime, { distRoot: ':memory:' });
}

export function adminCookieHeader(nowMs = Date.now()): string {
  const { token } = issueSessionToken(TEST_SESSION_SECRET, { nowMs });
  return `mg_session=${token}`;
}
