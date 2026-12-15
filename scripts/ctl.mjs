#!/usr/bin/env bun
import { DEFAULT_LISTEN_HOST, DEFAULT_PORTS } from '../packages/shared/src/defaults.ts';
import {
  resolveLogRotationFromEnv,
  rotateLogFileIfNeeded,
} from '../packages/shared/src/runtime/log-files.ts';
import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const OUT_DIR = path.join(ROOT_DIR, 'out');
const RUN_DIR = path.join(OUT_DIR, 'run');
const LOG_DIR = path.join(OUT_DIR, 'logs');
const DIST_DIR = path.join(OUT_DIR, 'dist');
const LOG_ROTATION = resolveLogRotationFromEnv(process.env);

const IS_WINDOWS = process.platform === 'win32';
const ALLOWED_ROOT_MD = /^README(?:_[A-Za-z0-9-]+)?\.md$|^AGENTS\.md$/;
const FORBIDDEN_OUT_DIRS = ['dist', 'build', 'target', 'bin', 'coverage'];
const CONVENTIONAL_RE =
  /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9._/-]+\))?!?: .{1,120}$/;

const SERVICES = [
  {
    name: 'mail-collector',
    entry: 'apps/mail-collector/src/server/index.ts',
    portEnv: 'MAIL_COLLECTOR_PORT',
    defaultPort: DEFAULT_PORTS.mailCollector,
    hostEnv: 'MAIL_COLLECTOR_HOST',
    defaultHost: DEFAULT_LISTEN_HOST,
    healthPath: '/api/health',
  },
  {
    name: 'webhook-hub',
    entry: 'apps/webhook-hub/src/server/index.ts',
    portEnv: 'WEBHOOK_HUB_ADMIN_PORT',
    defaultPort: DEFAULT_PORTS.webhookHubAdmin,
    hostEnv: 'WEBHOOK_HUB_ADMIN_HOST',
    defaultHost: DEFAULT_LISTEN_HOST,
    healthPath: '/api/health',
    publicPortEnv: 'WEBHOOK_HUB_PUBLIC_PORT',
    publicDefaultPort: DEFAULT_PORTS.webhookHubPublic,
    publicHostEnv: 'WEBHOOK_HUB_PUBLIC_HOST',
    publicDefaultHost: DEFAULT_LISTEN_HOST,
  },
  {
    name: 'chat-gateway',
    entry: 'apps/chat-gateway/src/server/index.ts',
    portEnv: 'CHAT_GATEWAY_PORT',
    defaultPort: DEFAULT_PORTS.chatGateway,
    hostEnv: 'CHAT_GATEWAY_HOST',
    defaultHost: DEFAULT_LISTEN_HOST,
    healthPath: '/api/health',
  },
].map((service) => ({
  ...service,
  port: Number(process.env[service.portEnv] ?? service.defaultPort),
  host: process.env[service.hostEnv] ?? service.defaultHost,
  ...(service.publicPortEnv
    ? {
        publicPort: Number(process.env[service.publicPortEnv] ?? service.publicDefaultPort),
        publicHost: process.env[service.publicHostEnv] ?? service.publicDefaultHost,
      }
    : {}),
}));

const WEB_APPS = ['mail-collector', 'webhook-hub', 'chat-gateway'];
/**
 * `bun run dev` keeps every console on the same port as `bun run start`. Vite owns that port
 * (HMR WebSocket included) and the Bun backend runs in a restartable in-process worker, so there
 * are no hidden backend or HMR ports. `WEBHOOK_HUB_PUBLIC_PORT` remains a real listener.
 */
// Provision shared local secrets once before children race to create the file.
async function serviceEnvironment(targets, dev) {
  const { loadRuntimeSecrets, localConsolePeers } =
    await import('../packages/shared/src/runtime/bootstrap.ts');
  const env = {
    ...process.env,
    ...(dev ? { MG_LOCAL_MODE: '1' } : {}),
    MG_LOG_DIR: LOG_DIR,
  };
  const secrets = loadRuntimeSecrets({ env, argv: [] });
  if (targets.length < 2) return env;
  const peers = localConsolePeers(secrets, env);
  return { ...env, MG_LOCAL_PEERS: JSON.stringify(peers) };
}
const WORKSPACE_MANIFESTS = [
  'packages/shared/package.json',
  'packages/ui/package.json',
  'apps/mail-collector/package.json',
  'apps/webhook-hub/package.json',
  'apps/chat-gateway/package.json',
  'apps/launcher/package.json',
];
const WORKSPACE_TSCONFIGS = [
  'tsconfig.json',
  'packages/shared/tsconfig.json',
  'packages/ui/tsconfig.json',
  'apps/mail-collector/tsconfig.json',
  'apps/webhook-hub/tsconfig.json',
  'apps/chat-gateway/tsconfig.json',
  'apps/launcher/tsconfig.json',
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runCommand(cmd, args, opts = {}) {
  const result = spawnSync(cmd, args, {
    cwd: opts.cwd ?? ROOT_DIR,
    env: { ...process.env, ...opts.env },
    encoding: 'utf8',
    shell: false,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
  };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function isPortOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(500);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/** Wildcard binds are probed through loopback; other host overrides (e.g. 127.0.0.2) stay intact. */
function connectHost(host) {
  return host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
}

function httpHost(host) {
  const resolved = connectHost(host);
  return resolved.includes(':') ? `[${resolved}]` : resolved;
}

async function waitForHealth(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return true;
    } catch {
      // retry until deadline
    }
    await sleep(200);
  }
  return false;
}

async function waitForPortClosed(port, timeoutMs = 8000, host = '127.0.0.1') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isPortOpen(port, host))) return true;
    await sleep(150);
  }
  return !(await isPortOpen(port, host));
}

function stateFile(name) {
  return path.join(RUN_DIR, `${name}.json`);
}

function logFile(name) {
  return path.join(LOG_DIR, `${name}.log`);
}

function errorLogFile(name) {
  return path.join(LOG_DIR, `${name}.error.log`);
}

function consoleLogFile(name) {
  return path.join(LOG_DIR, `${name}.console.log`);
}

function readState(name) {
  const file = stateFile(name);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function selectServices(onlyArg) {
  if (!onlyArg) return SERVICES;
  const matched = SERVICES.filter((s) => s.name === onlyArg);
  if (matched.length === 0) {
    throw new Error(
      `Unknown service "${onlyArg}". Available: ${SERVICES.map((s) => s.name).join(', ')}`,
    );
  }
  return matched;
}

function parseFlagValue(args, flag) {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === flag) return args[i + 1];
    if (args[i]?.startsWith(`${flag}=`)) return args[i].slice(flag.length + 1);
  }
  return undefined;
}

async function startServices(args) {
  const daemon = args.includes('--daemon');
  const only = parseFlagValue(args, '--only');
  const targets = selectServices(only);
  const env = await serviceEnvironment(targets, false);

  mkdirSync(RUN_DIR, { recursive: true });
  mkdirSync(LOG_DIR, { recursive: true });

  if (!daemon) {
    const children = [];
    for (const svc of targets) {
      const child = spawn('bun', ['run', svc.entry], {
        env,
        cwd: ROOT_DIR,
        stdio: ['inherit', 'pipe', 'pipe'],
      });
      child.stdout?.on('data', (chunk) => {
        process.stdout.write(chunk);
      });
      child.stderr?.on('data', (chunk) => {
        process.stderr.write(chunk);
      });
      children.push(child);
    }
    const shutdown = () => {
      for (const child of children) {
        if (!child.killed) child.kill('SIGTERM');
      }
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    await new Promise((resolve) => {
      let exited = 0;
      for (const child of children) {
        child.once('exit', () => {
          exited += 1;
          if (exited === children.length) resolve();
        });
      }
    });
    return;
  }

  for (const svc of targets) {
    const existing = readState(svc.name);
    if (existing && isPidAlive(existing.pid)) {
      console.log(`[start] ${svc.name} already running (pid=${existing.pid}, port=${svc.port})`);
      continue;
    }
    if (await isPortOpen(svc.port, connectHost(svc.host))) {
      throw new Error(
        `Port ${svc.port} for ${svc.name} is already occupied by an unmanaged process.`,
      );
    }

    const logPath = logFile(svc.name);
    const rawLogPath = consoleLogFile(svc.name);
    rotateLogFileIfNeeded(logPath, LOG_ROTATION);
    rotateLogFileIfNeeded(errorLogFile(svc.name), LOG_ROTATION);
    rotateLogFileIfNeeded(rawLogPath, LOG_ROTATION);
    const outFd = openSync(rawLogPath, 'a');
    const child = spawn('bun', ['run', svc.entry], {
      env: { ...env, MG_LOG_CONSOLE: '0' },
      cwd: ROOT_DIR,
      detached: true,
      stdio: ['ignore', outFd, outFd],
      windowsHide: true,
    });
    child.unref();
    closeSync(outFd);

    const record = {
      name: svc.name,
      pid: child.pid,
      port: svc.port,
      cmd: `bun run ${svc.entry}`,
      startedAt: new Date().toISOString(),
    };
    writeFileSync(stateFile(svc.name), `${JSON.stringify(record, null, 2)}\n`, 'utf8');

    const healthUrl = `http://${httpHost(svc.host)}:${svc.port}${svc.healthPath}`;
    const ready = await waitForHealth(healthUrl, 15_000);
    if (!ready) {
      await stopOne(svc);
      const tails = [logPath, rawLogPath]
        .filter((file) => existsSync(file))
        .map((file) => readFileSync(file, 'utf8').slice(-2000))
        .filter((tail) => tail.length > 0);
      throw new Error(`${svc.name} failed readiness probe (${healthUrl}).\n${tails.join('\n')}`);
    }
    console.log(
      `[start] ${svc.name} ready | pid=${record.pid} | port=${svc.port} | log=${path.relative(ROOT_DIR, logPath)}`,
    );
  }
}

function forwardPrefixed(child, label) {
  for (const stream of [child.stdout, child.stderr]) {
    if (!stream) continue;
    let pending = '';
    stream.on('data', (chunk) => {
      pending += chunk.toString();
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const line of lines) process.stdout.write(`[${label}] ${line}\n`);
    });
    stream.on('end', () => {
      if (pending.length > 0) process.stdout.write(`[${label}] ${pending}\n`);
      pending = '';
    });
  }
}

function terminateChild(child) {
  if (!child.pid || child.killed || child.exitCode !== null) return;
  if (IS_WINDOWS) {
    runCommand('taskkill', ['/PID', String(child.pid), '/T', '/F']);
    return;
  }
  child.kill('SIGTERM');
}

async function startDev(args) {
  const only = parseFlagValue(args, '--only');
  const targets = selectServices(only);

  for (const svc of targets) {
    if (await isPortOpen(svc.port, connectHost(svc.host))) {
      throw new Error(
        `[dev] ${svc.name} console port ${svc.port} on ${svc.host} is already in use. Run \`bun run stop -- --only ${svc.name}\` first.`,
      );
    }
    if (
      svc.publicPort !== undefined &&
      (await isPortOpen(svc.publicPort, connectHost(svc.publicHost)))
    ) {
      throw new Error(
        `[dev] ${svc.name} public ingress port ${svc.publicPort} on ${svc.publicHost} is already in use.`,
      );
    }
  }

  const children = [];
  const env = await serviceEnvironment(targets, true);
  let shuttingDown = false;
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const child of children) terminateChild(child);
    process.exit(code);
  };
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));

  for (const svc of targets) {
    const child = spawn('bun', ['scripts/dev.mjs', svc.name], {
      cwd: ROOT_DIR,
      stdio: ['inherit', 'pipe', 'pipe'],
      env,
    });
    forwardPrefixed(child, svc.name);
    children.push(child);
    child.once('exit', (code, signal) => {
      if (shuttingDown) return;
      console.error(
        `[dev] ${svc.name} exited unexpectedly (code=${String(code)}, signal=${String(signal)}); shutting down.`,
      );
      shutdown(1);
    });
  }

  for (const svc of targets) {
    const healthy = await waitForHealth(
      `http://${httpHost(svc.host)}:${svc.port}${svc.healthPath}`,
      30_000,
    );
    if (!healthy) {
      console.error(`[dev] ${svc.name} did not become ready on port ${svc.port}.`);
      shutdown(1);
      return;
    }
    console.log(
      `[dev] ${svc.name.padEnd(14)} http://${httpHost(svc.host)}:${svc.port}/  (HMR; API on the same port)`,
    );
  }

  console.log('[dev] same ports as `bun run start`, with hot updates. Ctrl+C to stop.');
  await new Promise(() => {});
}

async function stopOne(svc) {
  const state = readState(svc.name);
  if (!state) {
    console.log(`[stop] ${svc.name} not running`);
    return;
  }

  if (isPidAlive(state.pid)) {
    if (IS_WINDOWS) {
      runCommand('taskkill', ['/PID', String(state.pid), '/T', '/F']);
    } else {
      try {
        process.kill(-state.pid, 'SIGTERM');
      } catch {
        try {
          process.kill(state.pid, 'SIGTERM');
        } catch {
          // already exited
        }
      }
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && isPidAlive(state.pid)) {
        await sleep(100);
      }
      if (isPidAlive(state.pid)) {
        try {
          process.kill(-state.pid, 'SIGKILL');
        } catch {
          try {
            process.kill(state.pid, 'SIGKILL');
          } catch {
            // already exited
          }
        }
      }
    }
  }

  const closed = await waitForPortClosed(svc.port, 8000, connectHost(svc.host));
  rmSync(stateFile(svc.name), { force: true });
  if (!closed) {
    throw new Error(`${svc.name} stopped (pid=${state.pid}), but port ${svc.port} is still open.`);
  }
  console.log(`[stop] ${svc.name} stopped (pid=${state.pid}, port=${svc.port} released)`);
}

async function stopServices(args) {
  const only = parseFlagValue(args, '--only');
  const targets = selectServices(only);
  for (const svc of targets) {
    await stopOne(svc);
  }
}

async function statusServices() {
  console.log('service         | status  | pid    | port | log');
  console.log('----------------|---------|--------|------|---------------------------');
  for (const svc of SERVICES) {
    const state = readState(svc.name);
    const alive = state ? isPidAlive(state.pid) : false;
    const healthy = alive
      ? await waitForHealth(`http://${httpHost(svc.host)}:${svc.port}${svc.healthPath}`, 800)
      : false;
    const status = healthy ? 'running' : alive ? 'unready' : 'stopped';
    const pid = state ? String(state.pid) : '-';
    const relLog = path.relative(ROOT_DIR, logFile(svc.name));
    console.log(
      `${svc.name.padEnd(15)} | ${status.padEnd(7)} | ${pid.padEnd(6)} | ${String(svc.port).padEnd(4)} | ${relLog}`,
    );
  }
}

function checkTopologyAndVersion() {
  const errors = [];

  for (const entry of readdirSync(ROOT_DIR, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.md') && !ALLOWED_ROOT_MD.test(entry.name)) {
      errors.push(`Forbidden root Markdown file: ${entry.name} (move into docs/)`);
    }
    if (entry.isDirectory() && FORBIDDEN_OUT_DIRS.includes(entry.name)) {
      errors.push(`Forbidden root output directory: ${entry.name}/ (route into out/)`);
    }
  }

  for (const group of ['apps', 'packages']) {
    const groupDir = path.join(ROOT_DIR, group);
    if (!existsSync(groupDir)) continue;
    for (const pkg of readdirSync(groupDir, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      for (const bad of FORBIDDEN_OUT_DIRS) {
        if (existsSync(path.join(groupDir, pkg.name, bad))) {
          errors.push(`Forbidden subpackage output directory: ${group}/${pkg.name}/${bad}/`);
        }
      }
    }
  }

  const rootPkg = JSON.parse(readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const canonicalVersion = rootPkg.version;
  if (typeof canonicalVersion !== 'string' || !/^\d+\.\d+\.\d+/.test(canonicalVersion)) {
    errors.push(`Invalid canonical version in root package.json: ${String(canonicalVersion)}`);
  }

  for (const rel of WORKSPACE_MANIFESTS) {
    const full = path.join(ROOT_DIR, rel);
    if (!existsSync(full)) {
      errors.push(`Missing workspace manifest: ${rel}`);
      continue;
    }
    const pkg = JSON.parse(readFileSync(full, 'utf8'));
    if (pkg.version !== canonicalVersion) {
      errors.push(
        `Version drift in ${rel}: found "${String(pkg.version)}", expected "${canonicalVersion}"`,
      );
    }
  }

  const releaseTag = process.env.RELEASE_TAG;
  if (releaseTag) {
    const expectedTag = `v${canonicalVersion}`;
    if (releaseTag !== expectedTag) {
      errors.push(
        `RELEASE_TAG mismatch: tag "${releaseTag}" does not match canonical "${expectedTag}"`,
      );
    }
  }

  if (errors.length > 0) {
    return { status: 1, stdout: '', stderr: `${errors.join('\n')}\n` };
  }
  return {
    status: 0,
    stdout: `Canonical version ${canonicalVersion} verified across ${WORKSPACE_MANIFESTS.length} workspace manifests; topology clean.\n`,
    stderr: '',
  };
}

function buildWebBundles() {
  const logs = [];
  for (const app of WEB_APPS) {
    const configPath = path.join(ROOT_DIR, 'apps', app, 'vite.config.ts');
    const res = runCommand('bunx', ['vite', 'build', '--config', configPath]);
    logs.push(`=== vite build (${app}) ===\n${res.stdout}${res.stderr}`);
    if (res.status !== 0) {
      return { status: res.status, stdout: logs.join('\n'), stderr: '' };
    }
    const expectedIndex = path.join(DIST_DIR, app, 'index.html');
    if (!existsSync(expectedIndex)) {
      return {
        status: 1,
        stdout: logs.join('\n'),
        stderr: `Missing build artifact: ${path.relative(ROOT_DIR, expectedIndex)}\n`,
      };
    }
    if (existsSync(path.join(ROOT_DIR, 'apps', app, 'dist'))) {
      return {
        status: 1,
        stdout: logs.join('\n'),
        stderr: `Stray dist/ directory detected inside apps/${app}/\n`,
      };
    }
  }
  return { status: 0, stdout: logs.join('\n'), stderr: '' };
}

function runTypechecks() {
  const logs = [];
  for (const cfg of WORKSPACE_TSCONFIGS) {
    const res = runCommand('bunx', ['tsc', '--noEmit', '-p', cfg]);
    logs.push(`=== tsc (${cfg}) ===\n${res.stdout}${res.stderr}`);
    if (res.status !== 0) {
      return { status: res.status, stdout: logs.join('\n'), stderr: '' };
    }
  }
  return { status: 0, stdout: logs.join('\n'), stderr: '' };
}

function runTests() {
  const res = runCommand('bun', ['test']);
  const combined = `${res.stdout}\n${res.stderr}`;
  if (res.status !== 0) return res;
  const passMatch = combined.match(/(\d+)\s+pass/);
  const passed = passMatch ? Number(passMatch[1]) : 0;
  if (passed <= 0) {
    return {
      status: 1,
      stdout: res.stdout,
      stderr: `${res.stderr}\nQuality Gate error: 0 tests executed; empty test run cannot pass.\n`,
    };
  }
  return res;
}

function validateCommitSubject(subject) {
  const trimmed = subject.trim();
  if (!trimmed) return 'Commit message subject is empty.';
  if (/^Merge\b/.test(trimmed) || /^Revert "/.test(trimmed)) return null;
  if (!CONVENTIONAL_RE.test(trimmed)) {
    return `Invalid commit subject: "${trimmed}". Expected Conventional Commits format: <type>[(scope)][!]: <description>`;
  }
  return null;
}

function checkCommitMsgFile(filePath) {
  if (!filePath || !existsSync(filePath)) {
    console.error(`Commit message file not found: ${String(filePath)}`);
    process.exit(1);
  }
  const raw = readFileSync(filePath, 'utf8');
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith('#'));
  const err = validateCommitSubject(firstLine ?? '');
  if (err) {
    console.error(`[FAIL] commit-msg: ${err}`);
    process.exit(1);
  }
  console.log(`[PASS] commit-msg: "${firstLine}"`);
}

function checkCommitRange(range) {
  if (!range) {
    console.error('Usage: bun scripts/ctl.mjs commit-range <base>..<head>');
    process.exit(1);
  }
  const res = runCommand('git', ['log', '--format=%H%x1f%s', range]);
  if (res.status !== 0) {
    console.error(res.stderr || res.stdout || `git log failed for range ${range}`);
    process.exit(1);
  }
  const lines = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    console.log(`[PASS] commit-range (${range}): 0 commits in range`);
    return;
  }
  const failures = [];
  for (const line of lines) {
    const [sha, subject] = line.split('\x1f');
    const err = validateCommitSubject(subject ?? '');
    if (err) failures.push(`${sha?.slice(0, 8)}: ${err}`);
  }
  if (failures.length > 0) {
    console.error(`[FAIL] commit-range (${range}):\n${failures.join('\n')}`);
    process.exit(1);
  }
  console.log(`[PASS] commit-range (${range}): ${lines.length} commit(s) valid`);
}

function runQualityGate(args) {
  const verbose = args.includes('--verbose');
  const onlyStage = parseFlagValue(args, '--stage');

  const stages = [
    { name: 'topology-version', fn: checkTopologyAndVersion },
    { name: 'format', fn: () => runCommand('bunx', ['prettier', '--check', '.']) },
    { name: 'typecheck', fn: runTypechecks },
    { name: 'lint-lsp', fn: () => runCommand('bunx', ['eslint', '.', '--max-warnings', '0']) },
    { name: 'test', fn: runTests },
    { name: 'build', fn: buildWebBundles },
  ];

  const selected = onlyStage ? stages.filter((s) => s.name === onlyStage) : stages;
  if (selected.length === 0) {
    console.error(
      `Unknown stage "${onlyStage}". Available: ${stages.map((s) => s.name).join(', ')}`,
    );
    process.exit(1);
  }

  const totalStart = Date.now();
  for (const stage of selected) {
    const started = Date.now();
    const res = stage.fn();
    const elapsed = Date.now() - started;

    if (res.status !== 0) {
      console.error(`[FAIL] ${stage.name} (${elapsed}ms)`);
      if (res.stdout?.trim()) process.stderr.write(`${res.stdout}\n`);
      if (res.stderr?.trim()) process.stderr.write(`${res.stderr}\n`);
      if (res.error) console.error(res.error);
      process.exit(res.status || 1);
    }

    console.log(`[PASS] ${stage.name} (${elapsed}ms)`);
    if (verbose) {
      if (res.stdout?.trim()) process.stdout.write(`${res.stdout}\n`);
      if (res.stderr?.trim()) process.stderr.write(`${res.stderr}\n`);
    }
  }

  console.log(
    `[OK] Quality gate passed (${selected.length}/${selected.length} stages, ${Date.now() - totalStart}ms)`,
  );
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case 'dev':
      await startDev(args);
      break;
    case 'start':
      await startServices(args);
      break;
    case 'stop':
      await stopServices(args);
      break;
    case 'restart':
      await stopServices(args);
      await startServices(args);
      break;
    case 'status':
      await statusServices();
      break;
    case 'build': {
      const res = buildWebBundles();
      if (res.status !== 0) {
        if (res.stdout) process.stderr.write(res.stdout);
        if (res.stderr) process.stderr.write(res.stderr);
        process.exit(res.status);
      }
      console.log(`[OK] Built ${WEB_APPS.length} web bundles into out/dist/`);
      break;
    }
    case 'quality':
      runQualityGate(args);
      break;
    case 'commit-msg':
      checkCommitMsgFile(args[0]);
      break;
    case 'commit-range':
      checkCommitRange(args[0]);
      break;
    default:
      console.error(
        'Usage: bun scripts/ctl.mjs <dev|start|stop|restart|status|build|quality|commit-msg|commit-range> [options]',
      );
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
