import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { testDirectory } from '../support/test-directory.mjs';

test(
  'Mac device speech rejects unavailable offline resources and renders a real system voice',
  { skip: process.platform !== 'darwin', timeout: 120000 },
  async (t) => {
    const exec = promisify(execFile);
    const dir = await testDirectory('hh-device-speech-');
    const binary = join(dir, 'device-speech');
    await copyFile('apps/desktop/native/zipformer.cjs', join(dir, 'zipformer.cjs'));
    const fixture = join(dir, 'stream-fixture.cjs');
    await writeFile(
      fixture,
      `const assert = require('node:assert/strict');
      exports.OnlineRecognizer = class {
        constructor({ modelConfig }) {
          for (const name of ['encoder', 'decoder', 'joiner'])
            assert.ok(modelConfig.transducer[name].includes('/' + name + '-epoch-'));
          assert.ok(modelConfig.tokens.endsWith('/tokens.txt'));
        }
        createStream() {
          return {
            count: 0,
            acceptWaveform({ samples, sampleRate }) {
              assert.equal(sampleRate, 16000);
              if (!this.count) assert.deepEqual([...samples], [-1, 0.5]);
              this.pending = samples.length;
            },
            inputFinished() { this.done = true; }
          };
        }
        isReady(stream) { return stream.pending > 0; }
        decode(stream) { stream.count += stream.pending; stream.pending = 0; }
        getResult(stream) { return { text: (stream.done ? 'final ' : 'partial ') + stream.count }; }
      };`,
    );
    const options = { signal: t.signal };
    await exec(
      'xcrun',
      [
        'swiftc',
        ...[
          'DesktopLanguage',
          'DesktopStorage',
          'DesktopEdition',
          'RuntimeLog',
          'DesktopCommand',
          'DeviceSpeech',
          'SherpaSpeech',
        ].map((name) => 'apps/desktop/native/' + name + '.swift'),
        'tests/desktop/native-device-speech.swift',
        '-o',
        binary,
      ],
      options,
    );
    const checks = await exec(binary, [], {
      ...options,
      env: { ...process.env, HH_TEST_NODE: process.execPath, HH_TEST_STREAM_FIXTURE: fixture },
    });
    assert.match(checks.stdout, /offline synthesis and missing resources passed/);
    assert.match(checks.stdout, /streaming transport fixture passed/);
    if (process.env.HH_TEST_DEVICE_ASR === '1') {
      for (const [locale, voice, model, text] of [
        ['zh-CN', 'Tingting', 'dictation', '你好，今天天气很好。我们现在做一次离线语音识别测试。'],
        [
          'en-US',
          'Samantha',
          'dictation',
          'Today is a beautiful day. This is a test of offline speech recognition on this computer.',
        ],
        [
          'zh-CN',
          'Tingting',
          'transcription',
          '你好，今天天气很好。我们现在做一次离线语音识别测试。',
        ],
      ]) {
        const wav = join(dir, locale + '-' + model + '.wav');
        const sandbox = ['-p', '(version 1)(allow default)(deny network*)'];
        await exec(
          '/usr/bin/sandbox-exec',
          [
            ...sandbox,
            '/usr/bin/say',
            '-v',
            voice,
            '--file-format=WAVE',
            '--data-format=LEI16@16000',
            '-o',
            wav,
            text,
          ],
          options,
        );
        const { stdout } = await exec(
          '/usr/bin/sandbox-exec',
          [...sandbox, binary, wav, locale, model],
          options,
        );
        assert.match(stdout, /progressive and final recognition passed/);
        t.diagnostic(
          locale + ' ' + model + ' partial, final and cancel passed with process networking denied',
        );
      }
    }
  },
);
