import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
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
        ].map((name) => 'apps/desktop/native/' + name + '.swift'),
        'tests/desktop/native-device-speech.swift',
        '-o',
        binary,
      ],
      options,
    );
    const checks = await exec(binary, [], options);
    assert.match(checks.stdout, /offline synthesis and missing resources passed/);
    const sandbox = ['-p', '(version 1)(allow default)(deny network*)'];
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
