import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { testDirectory } from '../support/test-directory.mjs';

test(
  'Mac development app includes an executable Node for its Zipformer adapter',
  { skip: process.platform !== 'darwin', timeout: 120000 },
  async (t) => {
    const exec = promisify(execFile);
    const dir = await testDirectory('hh-zipformer-app-');
    const app = join(dir, 'Speech.app');
    const web = join(dir, 'web');
    await mkdir(web);
    await writeFile(join(web, 'index.html'), '<!doctype html>');
    const env = { ...process.env };
    delete env.HH_PACKAGED_DESKTOP_VERSION;
    await exec(
      process.execPath,
      ['scripts/build/macos-collector.mjs', app, '-', '--development', '--combined', web],
      { env, signal: t.signal },
    );
    const resources = join(app, 'Contents/Resources');
    await exec(join(resources, 'bin/node'), ['--check', join(resources, 'zipformer.cjs')], {
      signal: t.signal,
    });
  },
);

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
          'SpeechResources',
        ].map((name) => 'apps/desktop/native/' + name + '.swift'),
        'tests/desktop/native-device-speech.swift',
        '-o',
        binary,
      ],
      options,
    );
    const nativeOptions = {
      ...options,
      env: { ...process.env, HH_TEST_NODE: process.execPath, HH_TEST_STREAM_FIXTURE: fixture },
    };
    const checks = await exec(binary, [], nativeOptions);
    assert.match(checks.stdout, /offline synthesis and missing resources passed/);
    assert.match(checks.stdout, /streaming transport fixture passed/);
    assert.match(checks.stdout, /Managed speech catalog, integrity and directory layout passed/);
    const sandbox = ['-p', '(version 1)(allow default)(deny network*)'];
    // macOS can reapply the same profile. A distinct, more restrictive parent
    // reproduces the refusal to replace its policy with the child's network-only one.
    const denied = await exec(
      '/usr/bin/sandbox-exec',
      [
        '-p',
        sandbox[1] + '(deny file-write* (subpath "/Applications"))',
        binary,
        '--nested-sandbox',
      ],
      nativeOptions,
    );
    assert.match(denied.stdout, /Streaming sandbox denial reported/);
    assert.match(denied.stdout, /System voice sandbox denial reported/);
    const vits = process.env.HH_TEST_VITS_MODEL;
    const senseVoice = process.env.HH_TEST_SENSEVOICE_MODEL;
    if (vits || senseVoice) {
      assert.ok(vits && senseVoice, 'Set both local model paths for the offline round trip');
      const output = join(dir, 'vits.wav');
      const input = join(dir, 'sense-voice.wav');
      // Both commands are run in the network-denied sandbox by DeviceSpeech.
      const synthesis = await exec(binary, ['--synthesize', vits, output], options);
      assert.match(synthesis.stdout, /VITS returned non-silent audio/);
      await exec(
        '/usr/bin/afconvert',
        ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', output, input],
        options,
      );
      const recognition = await exec(binary, [input, 'zh-CN', 'sense-voice', senseVoice], options);
      assert.match(recognition.stdout, /SenseVoice recognized the expected words/);
      t.diagnostic('VITS to SenseVoice offline round trip passed');
    } else {
      t.diagnostic('VITS and SenseVoice model inference not run. No local model paths supplied.');
    }
    if (process.env.HH_TEST_DEVICE_TRANSLATION === '1') {
      for (const [locale, voice, phrase] of [
        ['zh-CN', 'Tingting', '我今天在商店买了五个苹果。'],
        ['en-US', 'Samantha', 'I bought five apples at the store today.'],
      ]) {
        const input = join(dir, locale + '-translation.wav');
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
            input,
            phrase,
          ],
          options,
        );
        const result = await exec(
          '/usr/bin/sandbox-exec',
          [...sandbox, binary, input, locale, 'dictation', '--translate'],
          options,
        );
        assert.match(result.stdout, /offline translation returned the expected target language/);
        t.diagnostic(locale + ' audio translated on stop with process networking denied');
      }
    } else if (checks.stdout.includes('missing translation assets prevented capture')) {
      t.diagnostic(
        'Missing offline translation assets prevented capture. Translation success unverified.',
      );
    }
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
