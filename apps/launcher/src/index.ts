import { startChatGatewayServer } from '@mg/chat-gateway';
import { startMailCollectorServer } from '@mg/mail-collector';
import { APP_VERSION, loadRuntimeSecrets, localConsolePeers, runWithPeerScope } from '@mg/shared';
import { startWebhookHubServers } from '@mg/webhook-hub';

export type LauncherMode = 'all' | 'collector' | 'hub' | 'gateway';

export interface LauncherOptions {
  mode: LauncherMode;
  showVersion: boolean;
}

const VALID_MODES: Record<LauncherMode, true> = {
  all: true,
  collector: true,
  hub: true,
  gateway: true,
};

function isLauncherMode(value: string): value is LauncherMode {
  return Object.hasOwn(VALID_MODES, value);
}

export function parseLauncherArgs(argv: readonly string[]): LauncherOptions {
  let mode: LauncherMode = 'all';
  let showVersion = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--version' || arg === '-v') {
      showVersion = true;
      continue;
    }
    if (arg?.startsWith('--mode=')) {
      const value = arg.slice('--mode='.length);
      if (!isLauncherMode(value)) {
        throw new Error(`Invalid --mode value: ${value}`);
      }
      mode = value;
      continue;
    }
    if (arg === '--mode') {
      const next = argv[i + 1];
      if (!next || !isLauncherMode(next)) {
        throw new Error(`Invalid --mode value: ${next ?? '(missing)'}`);
      }
      mode = next;
      i += 1;
    }
  }

  return { mode, showVersion };
}

export function runLauncher(argv: readonly string[] = process.argv.slice(2)): void {
  const options = parseLauncherArgs(argv);
  if (options.showVersion) {
    console.log(`message-gateway v${APP_VERSION}`);
    return;
  }

  const secrets = loadRuntimeSecrets({ argv });
  if (options.mode === 'all') {
    process.env.MG_LOCAL_PEERS = JSON.stringify(localConsolePeers(secrets, process.env));
  }
  if (options.mode === 'all' || options.mode === 'collector') {
    const s = runWithPeerScope(() => startMailCollectorServer({ secrets }));
    console.log(`[launcher] mail-collector http://${s.hostname}:${s.port}`);
  }
  if (options.mode === 'all' || options.mode === 'hub') {
    const { publicServer, adminServer } = runWithPeerScope(() =>
      startWebhookHubServers({ secrets }),
    );
    console.log(
      `[launcher] webhook-hub public=http://${publicServer.hostname}:${publicServer.port} admin=http://${adminServer.hostname}:${adminServer.port}`,
    );
  }
  if (options.mode === 'all' || options.mode === 'gateway') {
    const s = runWithPeerScope(() => startChatGatewayServer({ secrets }));
    console.log(`[launcher] chat-gateway http://${s.hostname}:${s.port}`);
  }
}

if (import.meta.main) {
  runLauncher();
}
