#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile, unlink, stat, rename, readdir } from 'node:fs/promises';
import { join, resolve, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { pnpmCommand, root } from '../../../scripts/dev/workspaces.mjs';

const [
  action = process.env.HH_MARKET_CONFIG ? 'start' : undefined,
  input = process.env.HH_MARKET_CONFIG,
] = process.argv.slice(2);
const windows = process.platform === 'win32';
const scheme = 'hiharness';
const bundle = windows ? 'HH.Desktop.MarketDev' : 'dev.hh.market.bridge';
const product = join(root, '.runtime', 'market-demo');
const dir = process.env.HH_MARKET_DATA_DIR
  ? resolve(process.env.HH_MARKET_DATA_DIR, 'market-client')
  : product;
const app = join(product, windows ? 'desktop' : 'HH Market Dev.app');
const executable = windows
  ? join(app, 'HH.Desktop.Windows.exe')
  : join(app, 'Contents', 'MacOS', 'HHCollector');
const connection = join(dir, 'connection.json');
const status = join(dir, 'status.json');
const stopFile = join(dir, 'stop');
const running = async () =>
  JSON.parse(
    await readFile(status, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return 'null';
      throw error;
    }),
  );
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const shell = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8' }).trim();
const report = (value) => console.log(JSON.stringify(value));
const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });
const runPnpm = (...args) => {
  const [cmd, params] = pnpmCommand(args);
  run(cmd, ...params);
};
const handler = '"' + executable + '" "%1"';
function windowsRegistration(name) {
  const key = 'HKCR\\' + name;
  const query = spawnSync('reg', ['query', key + '\\shell\\open\\command', '/ve'], {
    encoding: 'utf8',
  });
  if (query.error) throw query.error;
  if (query.status === 0)
    return { registered: query.stdout.trim().endsWith(handler), assigned: true };
  const existing = spawnSync('reg', ['query', key], { stdio: 'ignore' });
  if (existing.error) throw existing.error;
  return { registered: false, assigned: existing.status === 0 };
}
function registration() {
  if (windows) {
    const primary = windowsRegistration(scheme);
    return {
      registered: primary.registered,
      defaultHandler: primary.registered,
      publicHandler: windowsRegistration('hiharness-public').registered,
    };
  }
  return JSON.parse(
    shell('swift', [
      '-e',
      'import AppKit; let app = CommandLine.arguments[1]; let link = URL(string: "hiharness://market/open")!; let workspace = NSWorkspace.shared; let state = ["registered": workspace.urlsForApplications(toOpen: link).contains { $0.path == app }, "defaultHandler": workspace.urlForApplication(toOpen: link)?.path == app]; print(String(data: try! JSONSerialization.data(withJSONObject: state), encoding: .utf8)!)',
      app,
    ]),
  );
}
// Preserve user-selected protocol handlers. The explicit open command targets this build only.
function register() {
  if (windows) {
    for (const name of [scheme, 'hiharness-public']) {
      if (windowsRegistration(name).assigned) continue;
      const key = 'HKCU\\Software\\Classes\\' + name;
      shell('reg', ['add', key, '/v', 'URL Protocol', '/d', '', '/f']);
      shell('reg', ['add', key + '\\shell\\open\\command', '/ve', '/d', handler, '/f']);
    }
  } else
    shell(
      '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
      ['-f', app],
    );
  return registration();
}
async function launchWindows(...args) {
  const child = spawn(executable, args, { stdio: 'ignore', detached: true });
  await once(child, 'spawn');
  child.unref();
}
function quit() {
  if (windows) {
    shell(executable, ['--market-quit', connection]);
  } else
    shell('swift', [
      '-e',
      'import AppKit; for app in NSRunningApplication.runningApplications(withBundleIdentifier: "dev.hh.market.bridge") where app.bundleURL?.path == CommandLine.arguments[1] { app.terminate() }',
      app,
    ]);
}
async function digest() {
  const hash = createHash('sha256');
  for (const name of (await readdir(app, { recursive: true })).sort()) {
    const path = join(app, name);
    if ((await stat(path)).isFile())
      hash
        .update(name)
        .update('\0')
        .update(
          createHash('sha256')
            .update(await readFile(path))
            .digest(),
        );
  }
  return hash.digest('hex');
}
async function build() {
  runPnpm('typecheck');
  run(process.execPath, 'scripts/build/copy-assets.mjs');
  run(process.execPath, 'scripts/build/desktop-assets.mjs');
  process.env.HH_MARKET_DEMO = '1';
  runPnpm('--filter', '@hi-harness/desktop', 'build:web');
  if (windows) {
    const { buildWindowsDesktop } = await import('../../../scripts/build/windows-desktop.mjs');
    await buildWindowsDesktop(app, join(root, 'apps/desktop/dist/web'), true);
  } else
    run(
      process.execPath,
      'scripts/build/macos-collector.mjs',
      app,
      '-',
      '--development',
      '--market',
    );
  const info = {
    bundle,
    scheme,
    version: shell('git', ['rev-parse', 'HEAD']),
    dirty: Boolean(shell('git', ['status', '--porcelain'])),
    treeSha256: await digest(),
  };
  await writeFile(join(product, 'build.json'), JSON.stringify(info));
  report(info);
}

async function health(url) {
  try {
    return (
      await fetch(new URL('/healthz', url), {
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
      })
    ).ok;
  } catch {
    return false;
  }
}
async function start() {
  if (!input) throw new Error('Pass a local market trust configuration file');
  const file = resolve(input);
  const config = JSON.parse(await readFile(file, 'utf8'));
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(config.registryId)) throw new Error('Invalid market registry');
  const publicKey = config.publicKey?.startsWith('-----BEGIN PUBLIC KEY-----')
    ? config.publicKey
    : await readFile(resolve(dirname(file), config.publicKeyFile ?? config.publicKey), 'utf8');
  if (config.certificate && !process.env.NODE_EXTRA_CA_CERTS) {
    const tls = await import('node:tls');
    tls.setDefaultCACertificates([
      await readFile(resolve(dirname(file), config.certificate), 'utf8'),
    ]);
  }
  const info = JSON.parse(await readFile(join(product, 'build.json'), 'utf8'));
  if (
    info.bundle !== bundle ||
    info.scheme !== scheme ||
    info.version !== shell('git', ['rev-parse', 'HEAD']) ||
    info.treeSha256 !== (await digest())
  )
    throw new Error('Rebuild the changed client');
  const { readConfig, startRuntimeService, createMarketResolver } = await import(
    '../../runtime-service/dist/index.js'
  );
  const trustId = createHash('sha256')
    .update(JSON.stringify([config.registryId, config.keyId, publicKey]))
    .digest('hex');
  const checkpoint = join(dir, trustId + '.sequence');
  const saved = await readFile(checkpoint, 'utf8').catch((e) => {
    if (e.code !== 'ENOENT') throw e;
    return '0';
  });
  const minimumSequence = Math.max(Number(saved), config.minimumSequence ?? 0);
  const marketResolver = createMarketResolver({
    ...config,
    registryRoot: config.registryUrl ?? config.registryRoot,
    publicKey,
    minimumSequence,
  });
  const handlers = register();
  const dataRoot = join(dir, 'runtime');
  await mkdir(dataRoot, { recursive: true, mode: 0o700 });
  const runtimeConfigPath = join(dataRoot, 'runtimes.json');
  await writeFile(
    runtimeConfigPath,
    JSON.stringify({ profiles: [{ profileId: 'default', kind: 'pi', cwd: dataRoot }] }),
    { mode: 0o600 },
  );
  const previous = await readFile(connection, 'utf8')
    .then(JSON.parse)
    .catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
  const token = previous?.token ?? randomUUID();
  const port = previous ? Number(new URL(previous.url).port) : 0;
  const runtimeConfig = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      runtimeConfigPath,
      gateway: { port, host: '127.0.0.1', allowedOrigins: [] },
      pluginCatalog: join(root, 'distributions/public/dist/plugin-catalog.json'),
      storage: { dataRoot },
      agent: { config: { workspaceRoot: join(dataRoot, 'agents') } },
      accounts: [{ tenantId: 'demo', accountId: 'market-demo', token, manageHarnesses: true }],
    },
    { cwd: dataRoot },
  );
  const service = await startRuntimeService(runtimeConfig, { marketResolver });
  const id = randomUUID();
  let closing = false;
  async function shutdown() {
    if (closing) return;
    closing = true;
    try {
      quit();
    } finally {
      await service.stop();
      const temporary = checkpoint + '.' + id;
      await writeFile(temporary, String(marketResolver.sequence), { mode: 0o600, flag: 'wx' });
      await rename(temporary, checkpoint);
      await Promise.all(
        [status, stopFile].map((path) =>
          unlink(path).catch((e) => {
            if (e.code !== 'ENOENT') throw e;
          }),
        ),
      );
    }
  }
  process.once('SIGTERM', () => void shutdown());
  process.once('SIGINT', () => void shutdown());
  try {
    const url = service.url;
    if (!(await health(url))) throw new Error('Runtime health check failed');
    const temporary = connection + '.' + id;
    await writeFile(
      temporary,
      JSON.stringify({ url, token, agentId: 'default', marketRegistry: config.registryId }),
      {
        mode: 0o600,
        flag: 'wx',
      },
    );
    await rename(temporary, connection);
    const record = { ...info, url, id, pid: process.pid };
    await writeFile(status, JSON.stringify(record), { mode: 0o600 });
    if (windows) {
      await launchWindows('--connection', connection);
    } else
      shell('/usr/bin/open', [
        '-a',
        app,
        '--args',
        '--connection',
        connection,
        '--data-directory',
        join(dir, 'desktop'),
      ]);
    report({ ...info, url, healthy: true, ...handlers });
    while (!closing) {
      if (
        (await readFile(stopFile, 'utf8').catch((e) => {
          if (e.code !== 'ENOENT') throw e;
        })) === id
      )
        break;
      await delay(500);
    }
  } finally {
    await shutdown();
  }
}
if (!windows && process.platform !== 'darwin') throw new Error('Desktop requires macOS or Windows');
const state = await running();
const active = state && alive(state.pid);
if (action === 'status') {
  const { id, pid, ...info } = state ?? {};
  report({
    ...info,
    bundle,
    scheme,
    ...registration(),
    healthy: Boolean(active && (await health(state.url))),
    app: relative(root, app),
  });
} else if (action === 'open') {
  const { parseMarketLink } = await import('@hi-harness/contracts');
  if (!active || !input || !parseMarketLink(input, windows ? 'windows' : undefined))
    throw new Error('Start the demo and pass a valid market link');
  if (windows) await launchWindows('--connection', connection, input);
  else shell('/usr/bin/open', ['-a', app, input]);
} else if (action === 'stop') {
  if (active) {
    await writeFile(stopFile, state.id, { mode: 0o600 });
    for (let i = 0; i < 60 && (await running())?.id === state.id; i++) await delay(250);
    if ((await running())?.id === state.id) throw new Error('Runtime did not stop');
  }
  report({ stopped: true });
} else if (action === 'start' || action === 'build') {
  if (active) throw new Error('Stop the market demo before starting a new one');
  await mkdir(action === 'build' ? product : dir, { recursive: true, mode: 0o700 });
  if (action === 'build') await build();
  else await start();
} else
  throw new Error(
    'Usage: node ' +
      fileURLToPath(import.meta.url) +
      ' build | start <trust.json> | open <link> | status | stop',
  );
