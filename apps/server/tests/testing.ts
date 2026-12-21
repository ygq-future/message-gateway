import { createHmac } from 'node:crypto';
import { issueSessionToken, type RuntimeSecrets, type ServiceLogger } from '@mg/shared';
import type { Hono } from 'hono';
import { defaultGuardSettings } from '@mg/shared/contracts';
import type {
  GuardInstallation,
  GuardRemoteProbeResult,
  GuardSettings,
  GuardStatus,
  GuardTestResult,
} from '@mg/shared/contracts';
import { createWebhookHubAdminApp, createWebhookHubPublicApp } from '../src/hub-app';
import {
  beginAiProviderProbe,
  createAiProvider,
  recordAiProviderProbeResult,
  setAiMasterSwitch,
  type CreateAiProviderInput,
} from '../src/ai/providers';
import type { FetchLike } from '../src/ai/types';
import { PlaceholderVault } from '../src/redaction/placeholder-vault';
import type { RedactionDetector } from '../src/redaction/types';
import type { IngressBindTarget, NetworkInterfaceAddress } from '../src/network';
import {
  createWebhookHubRuntime,
  type GuardController,
  type WebhookHubEventSink,
  type WebhookHubRuntime,
} from '../src/runtime';
import { createSourceSchema, type SourceConfig } from '../src/sources/config';
import { createSource } from '../src/sources/repository';
import {
  createUnavailableChatGatewayPort,
  createUnavailableMailSourcePort,
  type ChatGatewayPort,
  type MailSourcePort,
} from '../src/runtime';

const TEST_SESSION_SECRET = 's'.repeat(64);
export const TEST_ENCRYPT_KEY = 'e'.repeat(64);
export const TEST_INTERNAL_TOKEN = 't'.repeat(64);

/** Reads Bun's per-request proxy from a captured fetch init in tests. */
export function readProxyFromInit(init: RequestInit | undefined): string | undefined {
  if (!init || !('proxy' in init)) return undefined;
  return typeof init.proxy === 'string' ? init.proxy : undefined;
}

/** In-process Chat Gateway fake for focused hub tests; unused methods keep unavailable defaults. */
export function createFakeChatGatewayPort(
  overrides: Partial<ChatGatewayPort> = {},
): ChatGatewayPort {
  return { ...createUnavailableChatGatewayPort(), ...overrides };
}

/** In-process Mail Collector source fake; unused methods keep unavailable defaults. */
export function createFakeMailSourcePort(overrides: Partial<MailSourcePort> = {}): MailSourcePort {
  return { ...createUnavailableMailSourcePort(), ...overrides };
}

export function createTestSecrets(): RuntimeSecrets {
  return {
    mode: 'local',
    dataDir: ':memory:',
    secretsFilePath: null,
    sessionSecret: TEST_SESSION_SECRET,
    encryptKey: TEST_ENCRYPT_KEY,
    needsPasswordSetup: false,
    verifyAdminPassword: (candidate: string) => Promise.resolve(candidate === 'password'),
  };
}

export interface TestRuntimeOptions {
  now?: () => number;
  onEvent?: WebhookHubEventSink;
  fetchImpl?: FetchLike;
  disableAuditRetention?: boolean;
  guard?: GuardController;
  logger?: ServiceLogger;
  networkInterfaces?: () => NetworkInterfaceAddress[];
  applyIngressBind?: (target: IngressBindTarget) => Promise<void>;
  adminPort?: number;
  gateway?: ChatGatewayPort;
  mailSources?: MailSourcePort;
  trustedProxyIps?: readonly string[];
  webhookMaxBodyBytes?: number;
}

export function createTestRuntime(options?: TestRuntimeOptions): WebhookHubRuntime {
  return createWebhookHubRuntime({
    dbPath: ':memory:',
    secrets: createTestSecrets(),
    now: options?.now,
    onEvent: options?.onEvent,
    fetchImpl: options?.fetchImpl,
    disableAuditRetention: options?.disableAuditRetention ?? true,
    guard: options?.guard ?? new FakeGuardController(),
    logger: options?.logger,
    adminPort: options?.adminPort ?? 3001,
    ...(options?.gateway ? { gateway: options.gateway } : {}),
    ...(options?.mailSources ? { mailSources: options.mailSources } : {}),
    ...(options?.networkInterfaces ? { networkInterfaces: options.networkInterfaces } : {}),
    ...(options?.applyIngressBind ? { applyIngressBind: options.applyIngressBind } : {}),
    ...(options?.trustedProxyIps ? { trustedProxyIps: options.trustedProxyIps } : {}),
    ...(options?.webhookMaxBodyBytes !== undefined
      ? { webhookMaxBodyBytes: options.webhookMaxBodyBytes }
      : {}),
  });
}

export interface FakeGuardOptions {
  settings?: GuardSettings;
  detector?: RedactionDetector;
  state?: GuardStatus['state'];
  installed?: boolean;
  error?: GuardStatus['error'];
  installation?: GuardInstallation;
  /** Mirrors a manager that rejects instead of recording download progress in status. */
  downloadError?: Error;
  installError?: Error;
  installState?: GuardStatus['state'];
  retryError?: Error;
  testError?: Error;
  /** Mirrors the manager's partial-removal outcome: delete resolves, status carries `error`. */
  deleteError?: Error;
  /** Mirrors a manager that rejects outright instead of recording a status. */
  deleteThrows?: Error;
  /** Result returned by `probeRemote`; defaults to a healthy probe result. */
  probeResult?: GuardRemoteProbeResult;
}

export const FAKE_GUARD_INSTALLATION: GuardInstallation = {
  directory: '/virtual/data/models/astrlink-guard/7216b6a3b897ef903d4b1ba367ae6fb95b0fa5e4',
  files: [
    {
      name: 'tokenizer.json',
      size: 1_502_881,
      url: 'https://huggingface.co/QuantumNous/astrlink-guard/resolve/7216b6a3b897ef903d4b1ba367ae6fb95b0fa5e4/int8/tokenizer.json',
    },
    {
      name: 'model_int8.onnx',
      size: 330_781,
      url: 'https://huggingface.co/QuantumNous/astrlink-guard/resolve/7216b6a3b897ef903d4b1ba367ae6fb95b0fa5e4/int8/model_int8.onnx',
    },
    {
      name: 'model_int8.onnx_data',
      size: 37_124_608,
      url: 'https://huggingface.co/QuantumNous/astrlink-guard/resolve/7216b6a3b897ef903d4b1ba367ae6fb95b0fa5e4/int8/model_int8.onnx_data',
    },
  ],
};

/**
 * Deterministic `GuardController` for server tests: records lifecycle calls and serves a
 * caller-supplied detector without touching model files or ONNX sessions.
 */
export class FakeGuardController implements GuardController {
  readonly configured: GuardSettings[] = [];
  downloadCount = 0;
  installCount = 0;
  probeUrls: string[] = [];
  retryCount = 0;
  testCount = 0;
  deleteCount = 0;
  detectorReads = 0;
  closed = false;
  private currentSettings: GuardSettings;
  private currentState: GuardStatus['state'];
  private currentInstalled: boolean;
  private currentError: GuardStatus['error'] = null;
  private currentDetector: RedactionDetector | undefined;
  private readonly downloadError: Error | undefined;
  private readonly installError: Error | undefined;
  private readonly installState: GuardStatus['state'];
  private readonly retryError: Error | undefined;
  private readonly testError: Error | undefined;
  private readonly deleteError: Error | undefined;
  private readonly deleteThrows: Error | undefined;
  private readonly probeResultValue: GuardRemoteProbeResult | undefined;
  private readonly installationValue: GuardInstallation;

  constructor(options?: FakeGuardOptions) {
    this.currentSettings = options?.settings ?? { ...defaultGuardSettings };
    this.currentDetector = options?.detector;
    this.currentState = options?.state ?? (this.currentDetector ? 'ready' : 'missing');
    this.currentInstalled =
      options?.installed ?? (this.currentState === 'ready' || this.currentState === 'installed');
    this.currentError = options?.error ?? null;
    this.downloadError = options?.downloadError;
    this.installError = options?.installError;
    this.installState = options?.installState ?? 'installed';
    this.retryError = options?.retryError;
    this.testError = options?.testError;
    this.deleteError = options?.deleteError;
    this.deleteThrows = options?.deleteThrows;
    this.probeResultValue = options?.probeResult;
    this.installationValue = options?.installation ?? FAKE_GUARD_INSTALLATION;
  }

  get detector(): RedactionDetector | undefined {
    this.detectorReads += 1;
    return this.currentDetector;
  }

  configure(settings: GuardSettings): void {
    const wasEnabled = this.currentSettings.enabled;
    this.configured.push(settings);
    this.currentSettings = settings;
    if (settings.remoteUrl) {
      this.currentState = settings.enabled ? 'ready' : 'installed';
      return;
    }
    if (settings.enabled && !wasEnabled && this.currentInstalled) {
      this.currentState = 'loading';
    }
  }

  status(): GuardStatus {
    return {
      settings: this.currentSettings,
      state: this.currentState,
      installed: this.currentInstalled,
      receivedBytes: this.currentState === 'downloading' ? 1024 : 0,
      totalBytes: this.currentState === 'downloading' ? 4096 : 0,
      error: this.currentError,
    };
  }

  installation(): GuardInstallation {
    return {
      directory: this.installationValue.directory,
      files: this.installationValue.files.map((file) => ({ ...file })),
    };
  }

  download(): Promise<void> {
    this.downloadCount += 1;
    if (this.downloadError) return Promise.reject(this.downloadError);
    this.currentError = null;
    this.currentState = 'downloading';
    return Promise.resolve();
  }

  install(): Promise<void> {
    this.installCount += 1;
    if (this.installError) return Promise.reject(this.installError);
    this.currentError = null;
    this.currentState = this.installState;
    if (this.installState === 'installed') this.currentInstalled = true;
    return Promise.resolve();
  }

  probeRemote(url: string): Promise<GuardRemoteProbeResult> {
    this.probeUrls.push(url);
    if (this.probeResultValue) {
      return Promise.resolve({ ...this.probeResultValue, url });
    }
    return Promise.resolve({
      available: true,
      url,
      latencyMs: 12,
      model: 'QuantumNous/astrlink-guard',
      variant: 'int8',
    });
  }

  retry(): Promise<void> {
    this.retryCount += 1;
    if (this.retryError) return Promise.reject(this.retryError);
    this.currentError = null;
    this.currentState = this.currentInstalled
      ? this.currentSettings.enabled
        ? 'loading'
        : 'installed'
      : 'missing';
    return Promise.resolve();
  }

  async test(text: string): Promise<GuardTestResult> {
    this.testCount += 1;
    if (this.testError) throw this.testError;
    if ((!this.currentInstalled && !this.currentSettings.remoteUrl) || !this.currentDetector) {
      throw new Error('AstrLink Guard model is not available');
    }
    const spans = await this.currentDetector.detect(text);
    const vault = new PlaceholderVault();
    try {
      const protectedValue = vault.protect(text, spans);
      return { text: protectedValue.text, spans: protectedValue.spans };
    } finally {
      vault.destroy();
    }
  }

  delete(): Promise<void> {
    this.deleteCount += 1;
    if (this.deleteThrows) return Promise.reject(this.deleteThrows);
    this.currentDetector = undefined;
    this.currentInstalled = false;
    this.currentState = this.deleteError ? 'error' : 'missing';
    this.currentError = this.deleteError ? 'delete' : null;
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
}

export function qualifyAiProvider(
  runtime: WebhookHubRuntime,
  providerId: string,
  nowMs = runtime.now(),
): void {
  const token = beginAiProviderProbe(runtime.db, providerId);
  if (!token) throw new Error(`AI provider "${providerId}" not found`);
  recordAiProviderProbeResult(runtime.db, providerId, {
    probeSeq: token.probeSeq,
    configVersion: token.configVersion,
    status: 'ok',
    latencyMs: 5,
    testedAtMs: nowMs,
  });
}

export function seedQualifiedAiProvider(
  runtime: WebhookHubRuntime,
  overrides: Partial<CreateAiProviderInput> = {},
  options?: { enableMaster?: boolean; nowMs?: number },
) {
  const nowMs = options?.nowMs ?? runtime.now();
  const provider = createAiProvider(
    runtime.db,
    {
      name: 'Mock provider',
      baseUrl: 'https://ai.test/v1',
      model: 'mock-1',
      apiKey: 'provider-secret',
      timeoutMs: 8000,
      priority: 10,
      enabled: true,
      ...overrides,
    },
    runtime.secrets.encryptKey,
    nowMs,
  );
  qualifyAiProvider(runtime, provider.id, nowMs);
  if (options?.enableMaster !== false) {
    setAiMasterSwitch(runtime.db, true, nowMs);
  }
  return provider;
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
  const secret = createHmac('sha256', TEST_SESSION_SECRET)
    .update('mg/session/webhook-hub/')
    .digest('base64url');
  const { token } = issueSessionToken(secret, { nowMs });
  return `mg_session_webhook-hub=${token}`;
}
