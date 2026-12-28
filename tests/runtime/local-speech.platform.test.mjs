import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { openTranscription, transcribeFile, synthesizeSpeech } from '@hi-harness/plugin-sdk';
import { localSpeech } from '../../apps/runtime-service/dist/speech/local.js';
import { models } from '../../apps/runtime-service/dist/speech/catalog.js';

// Use only resources that the test Runtime has already installed.
const data = process.env.HH_TEST_SPEECH_DATA_ROOT;
test(
  'Mac Runtime runs a real VITS to SenseVoice round trip without a desktop',
  { skip: !data, timeout: 120000 },
  async (t) => {
    const service = localSpeech(data);
    t.after(() => service.close());
    const voice = await service.connection('vits');
    const recognizer = await service.connection('sense-voice');
    assert.equal(voice.baseUrl, recognizer.baseUrl);
    const wave = await synthesizeSpeech(
      voice,
      '你好，今天天气很好。我们现在测试语音合成。',
      t.signal,
    );
    assert.equal(wave.toString('ascii', 0, 4), 'RIFF');
    assert.ok(wave.length > 4096 && wave.subarray(4096).some((byte) => byte !== 0));
    const text = await transcribeFile(recognizer, wave, 'voice.wav', 'audio/wav', t.signal);
    assert.match(text, /天气/);
    t.diagnostic('VITS produced ' + wave.length + ' bytes. SenseVoice recognized the test phrase.');
  },
);
test(
  'Mac Runtime returns partial and final hypotheses for the bundled Zipformer test clip',
  { skip: !data, timeout: 120000 },
  async (t) => {
    const service = localSpeech(data);
    t.after(() => service.close());
    const input = await readFile(
      join(data, 'speech-resources', models.zipformer.folder, 'test_wavs', '0.wav'),
    );
    assert.equal(input.toString('ascii', 36, 40), 'data');
    const config = await service.connection('zipformer');
    const stream = await openTranscription(config, t.signal);
    const partials = new Set();
    try {
      for (let offset = 44; offset < input.length; offset += 5120) {
        await stream.push(input.subarray(offset, offset + 5120));
        if (stream.text()) partials.add(stream.text());
      }
      assert.ok(partials.size > 1);
      assert.ok((await stream.finish()).trim());
      t.diagnostic('Zipformer produced ' + partials.size + ' distinct partial transcripts.');
    } finally {
      stream.close();
    }
  },
);
