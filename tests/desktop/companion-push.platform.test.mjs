import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const exec = promisify(execFile);
test(
  'Mac routes eligible notifications to selected installations with isolated cooldowns and safe copy',
  { skip: process.platform !== 'darwin', timeout: 60_000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hh-companion-push-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const binary = join(dir, 'push');
    await exec(
      'xcrun',
      [
        'swiftc',
        'apps/desktop/native/DesktopLanguage.swift',
        'apps/desktop/native/DesktopStorage.swift',
        'apps/desktop/native/DesktopEdition.swift',
        'apps/desktop/native/RuntimeLog.swift',
        'apps/desktop/native/CompanionState.swift',
        'apps/desktop/native/CompanionPushRouter.swift',
        'tests/desktop/native-companion-push.swift',
        '-o',
        binary,
      ],
      { signal: t.signal },
    );
    const { stdout } = await exec(binary, [], { signal: t.signal });
    assert.match(stdout, /Companion push routing passed/);
  },
);
