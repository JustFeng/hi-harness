import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { copyHubWebRTC } from './compact-runtime.mjs';

test('compact Runtime keeps the lazy WebRTC loader and its native binding together', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hh-runtime-webrtc-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'installed');
  const dist = join(dir, 'dist');
  const require = createRequire(join(dist, 'runtime.js'));
  const name = '@roamhq/wrtc-' + process.platform + '-' + process.arch;
  await mkdir(join(source, '@roamhq/wrtc'), { recursive: true });
  await writeFile(
    join(source, '@roamhq/wrtc/index.js'),
    `module.exports = require.resolve('${name}/wrtc.node');`,
  );

  await copyHubWebRTC(source, dist);
  assert.throws(() => require('@roamhq/wrtc'), { code: 'MODULE_NOT_FOUND' });

  await mkdir(join(source, name), { recursive: true });
  await writeFile(join(source, name, 'wrtc.node'), 'native binding fixture');
  await copyHubWebRTC(source, dist);
  await rm(source, { recursive: true });
  assert.equal(require('@roamhq/wrtc'), require.resolve(name + '/wrtc.node'));
});
