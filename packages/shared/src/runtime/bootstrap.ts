import { MIN_ADMIN_PASSWORD_LENGTH, DEFAULT_PORTS } from '../defaults';
import { createHmac } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  AdminSetupConflictError,
  InvalidCredentialsError,
  constantTimeEqual,
  generateRandomHex,
  hashPassword,
  verifyPassword,
  type AdminAuthProvider,
} from '../security';

export const REQUIRED_PRODUCTION_SECRET_ENV_VARS = [
  'ADMIN_PASSWORD',
  'SESSION_SECRET',
  'ENCRYPT_KEY',
  'INTERNAL_API_TOKEN',
] as const;

export type RequiredProductionSecretEnvVar = (typeof REQUIRED_PRODUCTION_SECRET_ENV_VARS)[number];

export const LOCAL_SECRETS_FILENAME = '.secrets.json';

const localSecretsFileSchema = z.object({
  version: z.literal(1),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }).optional(),
  sessionSecret: z.string().min(32),
  encryptKey: z.string().min(32),
  internalApiToken: z.string().min(32),
  adminPasswordHash: z.string().min(1).nullable(),
});
type LocalSecretsFile = z.infer<typeof localSecretsFileSchema>;

export class MissingSecretsError extends Error {
  readonly missingVars: readonly RequiredProductionSecretEnvVar[];

  constructor(missingVars: readonly RequiredProductionSecretEnvVar[]) {
    super(
      `Missing required production environment variables: ${missingVars.join(', ')}. ` +
        'Configure all required secrets or run in --local mode for single-machine local setup.',
    );
    this.name = 'MissingSecretsError';
    this.missingVars = [...missingVars];
  }
}

export interface RuntimePathOptions {
  /** CLI arguments (excluding runtime/script). Defaults to `process.argv.slice(2)`. */
  argv?: readonly string[];
  /** Environment dictionary. Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Working directory for relative paths. Defaults to `process.cwd()`. */
  cwd?: string;
  /** Executable path used in standalone binary mode. Defaults to `process.execPath`. */
  execPath?: string;
  /** Override standalone executable detection for deterministic testing. */
  isStandalone?: boolean;
}

function parseDataDirArg(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg.startsWith('--data-dir=')) {
      const value = arg.slice('--data-dir='.length).trim();
      if (value.length === 0) {
        throw new Error('Flag --data-dir requires a non-empty path');
      }
      return value;
    }
    if (arg === '--data-dir') {
      const next = argv[i + 1]?.trim();
      if (!next || next.startsWith('--')) {
        throw new Error('Flag --data-dir requires a non-empty path');
      }
      return next;
    }
  }
  return undefined;
}

/**
 * Resolves the persistent data directory according to priority:
 * 1. `--data-dir <path>` / `--data-dir=<path>` CLI flag
 * 2. `MG_DATA_DIR` environment variable
 * 3. Executable sibling `./data` when running as a standalone compiled binary
 * 4. `<cwd>/data` in source / container mode
 */
export function resolveDataDir(options?: RuntimePathOptions): string {
  const argv = options?.argv ?? process.argv.slice(2);
  const env = options?.env ?? process.env;
  const cwd = options?.cwd ?? process.cwd();

  const cliDir = parseDataDirArg(argv);
  if (cliDir !== undefined) {
    return path.resolve(cwd, cliDir);
  }

  const envDir = env.MG_DATA_DIR?.trim();
  if (envDir && envDir.length > 0) {
    return path.resolve(cwd, envDir);
  }

  const standalone = options?.isStandalone ?? Bun.isStandaloneExecutable;
  if (standalone) {
    const execPath = options?.execPath ?? process.execPath;
    return path.join(path.dirname(path.resolve(execPath)), 'data');
  }

  return path.resolve(cwd, 'data');
}

/**
 * Returns `true` when single-machine local mode is enabled via `--local` or `MG_LOCAL_MODE=true|1`.
 */
export function isLocalMode(options?: Pick<RuntimePathOptions, 'argv' | 'env'>): boolean {
  const argv = options?.argv ?? process.argv.slice(2);
  if (argv.includes('--local')) return true;
  const env = options?.env ?? process.env;
  const raw = env.MG_LOCAL_MODE?.trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

export interface RuntimeSecrets extends AdminAuthProvider {
  readonly mode: 'production' | 'local';
  readonly dataDir: string;
  readonly secretsFilePath: string | null;
  readonly sessionSecret: string;
  readonly encryptKey: string;
  readonly internalApiToken: string;
  readonly needsPasswordSetup: boolean;
  rotateInternalApiToken?(): string;
}

function consolePeerHost(raw: string | undefined): string {
  const host = raw?.trim();
  if (!host || host === '0.0.0.0' || host === '::') return '127.0.0.1';
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

/**
 * Builds same-machine peer seeds from the console host/port env vars. Development isolates a
 * second stack by pointing those vars at another loopback address; peers are always reached on the
 * console's own port because the dev entry shares the Vite listener with the API.
 */
export function localConsolePeers(
  secrets: RuntimeSecrets,
  env: Record<string, string | undefined>,
) {
  const ssoKey = createHmac('sha256', secrets.sessionSecret)
    .update('mg/local-console/sso')
    .digest('hex');
  const consoles = {
    'mail-collector': {
      host: consolePeerHost(env.MAIL_COLLECTOR_HOST),
      port: Number(env.MAIL_COLLECTOR_PORT ?? DEFAULT_PORTS.mailCollector),
    },
    'webhook-hub': {
      host: consolePeerHost(env.WEBHOOK_HUB_ADMIN_HOST),
      port: Number(env.WEBHOOK_HUB_ADMIN_PORT ?? DEFAULT_PORTS.webhookHubAdmin),
    },
    'chat-gateway': {
      host: consolePeerHost(env.CHAT_GATEWAY_HOST),
      port: Number(env.CHAT_GATEWAY_PORT ?? DEFAULT_PORTS.chatGateway),
    },
  };
  return Object.fromEntries(
    Object.entries(consoles).map(([name, { host, port }]) => [
      name,
      {
        url: `http://${host}:${port}`,
        adminUrl: `http://${host}:${port}`,
        sharedLocalToken: true,
        ssoKey,
      },
    ]),
  );
}

export interface LoadRuntimeSecretsOptions extends RuntimePathOptions {
  /** Explicitly toggle local vs production mode instead of inferring from argv/env. */
  localMode?: boolean;
  /** Explicitly set data directory instead of calling `resolveDataDir`. */
  dataDir?: string;
}

function readNonEmptyEnv(env: Record<string, string | undefined>, key: string): string | undefined {
  const value = env[key];
  if (value === undefined) return undefined;
  return value.trim().length > 0 ? value : undefined;
}

function writeSecretsFileAtomically(filePath: string, payload: LocalSecretsFile): void {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${generateRandomHex(4)}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  renameSync(tmpPath, filePath);
}

function loadOrCreateLocalSecretsFile(
  secretsFilePath: string,
  env: Record<string, string | undefined>,
): LocalSecretsFile {
  if (existsSync(secretsFilePath)) {
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(readFileSync(secretsFilePath, 'utf8'));
    } catch (err) {
      throw new Error(`Failed to parse local secrets file at ${secretsFilePath}`, { cause: err });
    }
    const parsed = localSecretsFileSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new Error(
        `Invalid local secrets file at ${secretsFilePath}: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
      );
    }
    return parsed.data;
  }

  const candidate = {
    version: 1 as const,
    createdAt: new Date().toISOString(),
    sessionSecret: readNonEmptyEnv(env, 'SESSION_SECRET') ?? generateRandomHex(32),
    encryptKey: readNonEmptyEnv(env, 'ENCRYPT_KEY') ?? generateRandomHex(32),
    internalApiToken: readNonEmptyEnv(env, 'INTERNAL_API_TOKEN') ?? generateRandomHex(32),
    adminPasswordHash: null,
  };
  const validated = localSecretsFileSchema.safeParse(candidate);
  if (!validated.success) {
    throw new Error(
      `Invalid initial local secrets configuration: ${validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  writeSecretsFileAtomically(secretsFilePath, validated.data);
  return validated.data;
}

/**
 * Dual-mode runtime secrets loader:
 * - Production/Docker mode: strictly fails fast with `MissingSecretsError` listing every missing
 *   required environment variable (`ADMIN_PASSWORD`, `SESSION_SECRET`, `ENCRYPT_KEY`, `INTERNAL_API_TOKEN`).
 * - Local mode (`--local`): auto-generates and persists high-entropy random secrets in
 *   `<dataDir>/.secrets.json` and tracks first-run admin password setup state.
 */
export function loadRuntimeSecrets(options?: LoadRuntimeSecretsOptions): RuntimeSecrets {
  const env = options?.env ?? process.env;
  const localMode = options?.localMode ?? isLocalMode(options);
  const dataDir = options?.dataDir ? path.resolve(options.dataDir) : resolveDataDir(options);

  if (!localMode) {
    const missing: RequiredProductionSecretEnvVar[] = [];
    for (const envVar of REQUIRED_PRODUCTION_SECRET_ENV_VARS) {
      if (readNonEmptyEnv(env, envVar) === undefined) {
        missing.push(envVar);
      }
    }
    if (missing.length > 0) {
      throw new MissingSecretsError(missing);
    }

    const adminPassword = readNonEmptyEnv(env, 'ADMIN_PASSWORD') as string;
    const sessionSecret = readNonEmptyEnv(env, 'SESSION_SECRET') as string;
    const encryptKey = readNonEmptyEnv(env, 'ENCRYPT_KEY') as string;
    const internalApiToken = readNonEmptyEnv(env, 'INTERNAL_API_TOKEN') as string;

    return {
      mode: 'production',
      dataDir,
      secretsFilePath: null,
      sessionSecret,
      encryptKey,
      internalApiToken,
      needsPasswordSetup: false,
      async verifyAdminPassword(candidate: string): Promise<boolean> {
        if (adminPassword.startsWith('scrypt$')) {
          return verifyPassword(candidate, adminPassword);
        }
        return constantTimeEqual(candidate, adminPassword);
      },
    };
  }

  const secretsFilePath = path.join(dataDir, LOCAL_SECRETS_FILENAME);
  let state = loadOrCreateLocalSecretsFile(secretsFilePath, env);
  let passwordMutationInProgress = false;
  // Local consoles can run in separate processes sharing the same credential file.
  const refresh = () => {
    state = localSecretsFileSchema.parse(JSON.parse(readFileSync(secretsFilePath, 'utf8')));
    return state;
  };
  const mutate = (change: (current: LocalSecretsFile) => LocalSecretsFile) => {
    const lock = `${secretsFilePath}.lock`;
    try {
      mkdirSync(lock);
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error;
      // Only synchronous file I/O runs under this lock. Recover after an interrupted write.
      if (Date.now() - statSync(lock).mtimeMs < 60_000) throw new AdminSetupConflictError();
      rmdirSync(lock);
      mkdirSync(lock);
    }
    try {
      const next = change(refresh());
      next.updatedAt = new Date().toISOString();
      writeSecretsFileAtomically(secretsFilePath, next);
      state = next;
    } finally {
      rmdirSync(lock);
    }
  };
  const updatePassword = (expected: string | null, adminPasswordHash: string) => {
    mutate((current) => {
      if (current.adminPasswordHash !== expected) throw new AdminSetupConflictError();
      return { ...current, adminPasswordHash };
    });
  };
  return {
    mode: 'local',
    dataDir,
    secretsFilePath,
    sessionSecret: state.sessionSecret,
    encryptKey: state.encryptKey,
    get internalApiToken(): string {
      return refresh().internalApiToken;
    },
    get needsPasswordSetup(): boolean {
      return refresh().adminPasswordHash === null;
    },
    async verifyAdminPassword(candidate: string): Promise<boolean> {
      const hash = refresh().adminPasswordHash;
      return hash !== null && verifyPassword(candidate, hash);
    },
    async setupAdminPassword(newPassword: string): Promise<void> {
      if (refresh().adminPasswordHash !== null || passwordMutationInProgress) {
        throw new AdminSetupConflictError();
      }
      if (newPassword.length < MIN_ADMIN_PASSWORD_LENGTH) {
        throw new Error(`Password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters`);
      }
      passwordMutationInProgress = true;
      try {
        const adminPasswordHash = await hashPassword(newPassword);
        updatePassword(null, adminPasswordHash);
      } finally {
        passwordMutationInProgress = false;
      }
    },
    async changeAdminPassword(currentPassword: string, newPassword: string): Promise<void> {
      const previousHash = refresh().adminPasswordHash;
      if (previousHash === null) {
        throw new Error('Initial admin password setup required');
      }
      if (passwordMutationInProgress) {
        throw new AdminSetupConflictError('Password update already in progress');
      }
      passwordMutationInProgress = true;
      try {
        const valid = await verifyPassword(currentPassword, previousHash);
        if (!valid) {
          throw new InvalidCredentialsError('Current password is incorrect');
        }
        if (newPassword.length < MIN_ADMIN_PASSWORD_LENGTH) {
          throw new Error(`Password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters`);
        }
        const adminPasswordHash = await hashPassword(newPassword);
        updatePassword(previousHash, adminPasswordHash);
      } finally {
        passwordMutationInProgress = false;
      }
    },
    rotateInternalApiToken(): string {
      const nextToken = generateRandomHex(32);
      mutate((current) => ({ ...current, internalApiToken: nextToken }));
      return nextToken;
    },
  };
}
