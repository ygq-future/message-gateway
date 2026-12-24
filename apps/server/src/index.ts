import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { APP_VERSION, REQUIRED_PRODUCTION_SECRET_ENV_VARS, normalizeBasePath } from '@mg/shared';
import {
  startApplication,
  startDevBackend,
  type ApplicationHandle,
  type DevBackendHandle,
  type StartApplicationOptions,
} from './app-composition';
import {
  isExistingInstanceRunning,
  showWindowsErrorDialog,
  startWindowsTray,
  type WindowsTrayHandle,
} from './tray-windows';

export {
  startApplication,
  startDevBackend,
  type ApplicationHandle,
  type DevBackendHandle,
  type StartApplicationOptions,
};

export interface LauncherOptions {
  showVersion: boolean;
}

export function parseLauncherArgs(argv: readonly string[]): LauncherOptions {
  let showVersion = false;
  for (const arg of argv) {
    if (arg === '--version' || arg === '-v') showVersion = true;
  }
  return { showVersion };
}

function toBrowserUrl(rawUrl: string): string {
  const parsedUrl = new URL(rawUrl);
  if (parsedUrl.hostname === '0.0.0.0' || parsedUrl.hostname === '::') {
    parsedUrl.hostname = '127.0.0.1';
  }
  return parsedUrl.toString();
}

function openExternalTarget(target: string): void {
  const child =
    process.platform === 'win32'
      ? spawn('cmd', ['/c', 'start', '', target], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        })
      : process.platform === 'darwin'
        ? spawn('open', [target], { detached: true, stdio: 'ignore' })
        : spawn('xdg-open', [target], { detached: true, stdio: 'ignore' });
  child.unref();
}

function resolveConfiguredAdminUrl(env: NodeJS.ProcessEnv): string {
  const host = env.WEBHOOK_HUB_ADMIN_HOST?.trim() || '127.0.0.1';
  const port = env.WEBHOOK_HUB_ADMIN_PORT?.trim() || '3001';
  const basePath = normalizeBasePath(env.WEBHOOK_HUB_ADMIN_BASE_PATH);
  return toBrowserUrl(`http://${host}:${port}${basePath}`);
}

export async function runLauncher(
  argv: readonly string[] = process.argv.slice(2),
): Promise<ApplicationHandle | undefined> {
  const options = parseLauncherArgs(argv);
  if (options.showVersion) {
    console.log(`message-gateway v${APP_VERSION}`);
    return undefined;
  }
  const shouldOpenBrowser =
    Bun.isStandaloneExecutable &&
    !argv.includes('--no-open') &&
    process.env.MG_NO_OPEN !== '1' &&
    !process.env.CI;
  const hasProductionSecretEnv = REQUIRED_PRODUCTION_SECRET_ENV_VARS.some(
    (key) => (process.env[key]?.trim().length ?? 0) > 0,
  );
  const autoLocalMode =
    Bun.isStandaloneExecutable &&
    !argv.includes('--local') &&
    process.env.MG_LOCAL_MODE === undefined &&
    !hasProductionSecretEnv;

  let handle: ApplicationHandle;
  try {
    handle = await startApplication({
      argv,
      ...(autoLocalMode ? { localMode: true } : {}),
    });
  } catch (err) {
    // When double-clicked again while already running in tray, open the existing console and exit.
    if (shouldOpenBrowser) {
      const candidateAdminUrl = resolveConfiguredAdminUrl(process.env);
      if (await isExistingInstanceRunning(candidateAdminUrl)) {
        try {
          openExternalTarget(candidateAdminUrl);
        } catch {
          // Ignore browser-launch failures when handing off to the existing instance.
        }
        return undefined;
      }
    }
    throw err;
  }

  handle.runtime.logger.info(
    'server',
    `Listening on public=${handle.publicUrl} admin=${handle.adminUrl}`,
    { logLevel: handle.runtime.logger.level },
  );
  const browserUrl = toBrowserUrl(handle.adminUrl);
  const dataDir = handle.runtime.secrets.dataDir;
  let tray: WindowsTrayHandle | null = null;
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    tray?.stop();
    handle.runtime.logger.info('server', 'Received shutdown signal, draining connections');
    const failsafe = setTimeout(() => process.exit(0), 3000);
    failsafe.unref();
    void handle.stop().finally(() => {
      clearTimeout(failsafe);
      process.exit(0);
    });
  };

  if (
    Bun.isStandaloneExecutable &&
    process.platform === 'win32' &&
    !argv.includes('--no-tray') &&
    process.env.MG_NO_TRAY !== '1' &&
    !process.env.CI
  ) {
    tray = startWindowsTray({
      tooltip: `Message Gateway v${APP_VERSION}`,
      onOpenConsole: () => {
        try {
          openExternalTarget(browserUrl);
        } catch (err) {
          handle.runtime.logger.warn('server', 'Failed to open browser from tray', { error: err });
        }
      },
      onOpenDataDir: () => {
        try {
          openExternalTarget(dataDir);
        } catch (err) {
          handle.runtime.logger.warn('server', 'Failed to open data directory from tray', {
            error: err,
          });
        }
      },
      onExit: shutdown,
      onError: (err) => {
        handle.runtime.logger.warn('server', 'Windows system tray error', { error: err });
      },
    });
  }

  if (shouldOpenBrowser) {
    try {
      openExternalTarget(browserUrl);
    } catch (err) {
      handle.runtime.logger.warn('server', 'Failed to open browser automatically', {
        url: browserUrl,
        error: err,
      });
    }
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGBREAK', shutdown);
  process.on('SIGHUP', shutdown);
  return handle;
}

function reportFatalStartupError(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  console.error(message);
  if (!Bun.isStandaloneExecutable || process.platform !== 'win32') return;
  const logDir = path.join(path.dirname(process.execPath), 'data');
  const logFile = path.join(logDir, 'startup-error.log');
  try {
    mkdirSync(logDir, { recursive: true });
    appendFileSync(logFile, `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // Best-effort diagnostic logging only.
  }
  if (!process.env.CI && process.env.MG_NO_DIALOG !== '1') {
    showWindowsErrorDialog('Message Gateway 启动失败', `${message}\n\n错误日志：${logFile}`);
  }
}

if (import.meta.main) {
  void runLauncher().catch((err: unknown) => {
    reportFatalStartupError(err);
    process.exit(1);
  });
}
