import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SUPPORTED_TARGETS = [
  'bun-windows-x64',
  'bun-darwin-arm64',
  'bun-darwin-x64',
  'bun-linux-x64',
  'bun-linux-arm64',
] as const;

type SupportedTarget = (typeof SUPPORTED_TARGETS)[number];

const ROOT_DIR = path.resolve(import.meta.dir, '..');
const BIN_DIR = path.join(ROOT_DIR, 'out', 'bin');
const CONSOLE_DIST_DIR = path.join(ROOT_DIR, 'out', 'dist', 'console');
const WINDOWS_ICON_PATH = path.join(ROOT_DIR, 'scripts', 'assets', 'message-gateway.ico');

const COMMON_ENTRYPOINTS = [
  'apps/server/src/index.ts',
  'apps/server/src/mail/imap/parser.ts',
  'apps/server/src/redaction/astrlink-guard/inference.ts',
] as const;

const WINDOWS_ONLY_ENTRYPOINTS = ['apps/server/src/tray-windows-worker.ts'] as const;

function detectHostTarget(): SupportedTarget {
  const osMap: Partial<Record<NodeJS.Platform, string>> = {
    win32: 'windows',
    darwin: 'darwin',
    linux: 'linux',
  };
  const archMap: Partial<Record<NodeJS.Architecture, string>> = {
    x64: 'x64',
    arm64: 'arm64',
  };
  const os = osMap[process.platform];
  const arch = archMap[process.arch];
  const candidate = `bun-${os}-${arch}`;
  if ((SUPPORTED_TARGETS as readonly string[]).includes(candidate)) {
    return candidate as SupportedTarget;
  }
  throw new Error(
    `Unsupported host platform for binary build: ${process.platform}-${process.arch}`,
  );
}

function parseTargets(argv: readonly string[]): SupportedTarget[] {
  if (argv.includes('--all')) {
    return [...SUPPORTED_TARGETS];
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    const raw = arg.startsWith('--target=')
      ? arg.slice('--target='.length)
      : arg === '--target'
        ? argv[i + 1]
        : undefined;
    if (raw === undefined) continue;
    if (!(SUPPORTED_TARGETS as readonly string[]).includes(raw)) {
      throw new Error(`Unsupported target "${raw}". Supported: ${SUPPORTED_TARGETS.join(', ')}`);
    }
    return [raw as SupportedTarget];
  }
  return [detectHostTarget()];
}

function readCanonicalVersion(): string {
  const raw = JSON.parse(readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')) as {
    version?: unknown;
  };
  if (typeof raw.version !== 'string' || !/^\d+\.\d+\.\d+/.test(raw.version)) {
    throw new Error(`Invalid canonical version in package.json: ${String(raw.version)}`);
  }
  return raw.version;
}

function toWindowsVersion(semver: string): string {
  const match = semver.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return '0.0.0.0';
  return `${match[1]}.${match[2]}.${match[3]}.0`;
}

function ensureConsoleBundle(): void {
  const indexHtml = path.join(CONSOLE_DIST_DIR, 'index.html');
  if (existsSync(indexHtml)) return;
  console.log('Console bundle missing, running `bun run build`...');
  const res = spawnSync('bun', ['run', 'build'], { cwd: ROOT_DIR, stdio: 'inherit' });
  if (res.status !== 0) {
    throw new Error(`Failed to build console bundle (exit ${String(res.status)})`);
  }
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function buildTarget(target: SupportedTarget, version: string): void {
  const ext = target.startsWith('bun-windows-') ? '.exe' : '';
  const outfile = path.join(BIN_DIR, `message-gateway-${target}${ext}`);
  const relOutfile = path.relative(ROOT_DIR, outfile);
  const relConsoleDist = path.relative(ROOT_DIR, CONSOLE_DIST_DIR);

  const args = [
    'build',
    '--compile',
    '--minify',
    `--target=${target}`,
    `--outfile=${relOutfile}`,
    '--asset',
    relConsoleDist,
  ];

  if (target.startsWith('bun-windows-')) {
    args.push(
      '--windows-hide-console',
      '--windows-title=Message Gateway',
      `--windows-version=${toWindowsVersion(version)}`,
      '--windows-description=Personal notification aggregation and smart forwarding platform',
    );
    if (existsSync(WINDOWS_ICON_PATH)) {
      args.push(`--windows-icon=${path.relative(ROOT_DIR, WINDOWS_ICON_PATH)}`);
    }
  }

  args.push(...COMMON_ENTRYPOINTS);
  if (target.startsWith('bun-windows-')) {
    args.push(...WINDOWS_ONLY_ENTRYPOINTS);
  }

  console.log(`Building ${relOutfile} (v${version})...`);
  const started = Date.now();
  const res = spawnSync('bun', args, { cwd: ROOT_DIR, stdio: 'inherit' });
  if (res.status !== 0) {
    throw new Error(`bun build --compile failed for ${target} (exit ${String(res.status)})`);
  }
  const size = statSync(outfile).size;
  const elapsed = ((Date.now() - started) / 1000).toFixed(2);
  console.log(`[OK] ${relOutfile} (${formatMiB(size)}, ${elapsed}s)`);
}

function main(): void {
  const targets = parseTargets(process.argv.slice(2));
  const version = readCanonicalVersion();
  ensureConsoleBundle();
  mkdirSync(BIN_DIR, { recursive: true });
  for (const target of targets) {
    buildTarget(target, version);
  }
}

main();
