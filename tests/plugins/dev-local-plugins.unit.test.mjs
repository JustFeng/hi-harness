import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createDevPluginCatalog, parseLocalPluginArgs } from '../../scripts/dev/local-plugins.mjs';

const exec = promisify(execFile);
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

test('parseLocalPluginArgs separates --local-plugin flags and env entries from desktop args', () => {
  const parsed = parseLocalPluginArgs(
    ['--chat-only', '--local-plugin', '/tmp/plugin-a', '--local-plugin=/tmp/plugin-b'],
    { HH_DEV_LOCAL_PLUGINS: '/tmp/plugin-a' },
  );
  assert.deepEqual(parsed.remainingArgs, ['--chat-only']);
  assert.equal(parsed.directories.length, 2);
});

test('createDevPluginCatalog computes UI asset SHA-256 and production entrypoints reject local dev plugins', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hh-dev-local-plugin-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // Create a temp local plugin with UI assets to verify dev catalog generation.
  const fixtureDir = join(dir, 'fixture-plugin');
  await mkdir(join(fixtureDir, 'ui'), { recursive: true });
  await writeFile(join(fixtureDir, 'ui', 'index.js'), 'export function mount() {}\n');
  await writeFile(join(fixtureDir, 'ui', 'style.css'), ':host { display: block; }\n');
  await writeFile(
    join(fixtureDir, 'extension.mjs'),
    `export const fixture = {
      manifest: {
        id: 'fixture-dev-local',
        kind: 'extension',
        version: '0.1.0',
        contractVersion: 1,
        implementation: 'experimental',
        capabilities: ['http:register'],
      },
      async create() {},
    };\n`,
  );
  await writeFile(
    join(fixtureDir, 'package.json'),
    JSON.stringify({
      name: 'fixture-dev-local',
      type: 'module',
      hhDevPlugin: {
        entry: './extension.mjs',
        export: 'fixture',
        assets: './ui',
        ui: {
          contractVersion: 1,
          defaultLocale: 'en',
          entries: { desktop: 'index.js' },
          files: ['index.js', 'style.css'],
          contributions: [
            {
              id: 'fixture',
              label: 'Fixture',
              kind: 'page',
              target: 'app.navigation',
              mode: 'append',
              icon: 'link',
            },
          ],
        },
      },
    }),
  );

  const baseCatalog = join(repoRoot, 'distributions/public/dist/plugin-catalog.json');
  const { catalogPath, cleanup } = await createDevPluginCatalog(baseCatalog, [fixtureDir]);
  t.after(cleanup);

  const merged = JSON.parse(await readFile(catalogPath, 'utf8'));
  const entry = merged.plugins.find((item) => item.manifest.id === 'fixture-dev-local');
  assert.ok(entry);
  assert.deepEqual(
    entry.manifest.ui.files.map((f) => f.path),
    ['index.js', 'style.css'],
  );
  assert.ok(entry.manifest.ui.files.every((f) => /^[a-f0-9]{64}$/.test(f.sha256)));

  // Sentinel plugin writes a marker file if imported by production entrypoints.
  const sentinelDir = join(dir, 'sentinel-plugin');
  const markerFile = join(dir, 'sentinel-executed.txt');
  await mkdir(sentinelDir);
  await writeFile(
    join(sentinelDir, 'index.mjs'),
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(markerFile)}, 'executed'); export const sentinel = { manifest: { id: 'sentinel-dev', kind: 'extension', version: '0.1.0', contractVersion: 1, implementation: 'experimental' }, async create() {} };\n`,
  );
  await writeFile(
    join(sentinelDir, 'package.json'),
    JSON.stringify({
      name: 'sentinel-dev',
      type: 'module',
      hhDevPlugin: { entry: './index.mjs', export: 'sentinel' },
    }),
  );

  for (const prodEntry of [
    join(repoRoot, 'distributions/public/dist/runtime.js'),
    join(repoRoot, 'distributions/public/dist/desktop.js'),
  ]) {
    await assert.rejects(
      () =>
        exec(process.execPath, [prodEntry], {
          env: { ...process.env, HH_DEV_LOCAL_PLUGINS: sentinelDir },
        }),
      (err) => err.code === 1 && err.stderr.includes('local_dev_plugins_not_allowed'),
    );
    await assert.rejects(
      () =>
        exec(process.execPath, [prodEntry, '--local-plugin', sentinelDir], {
          env: { ...process.env, HH_DEV_LOCAL_PLUGINS: '' },
        }),
      (err) => err.code === 1 && err.stderr.includes('local_dev_plugins_not_allowed'),
    );
  }
  await assert.rejects(() => access(markerFile), { code: 'ENOENT' });
});
