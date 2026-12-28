import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeFile, mkdir, readdir } from 'node:fs/promises';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { SpeechResources } from '../../apps/runtime-service/dist/speech/resources.js';
import { testDirectory } from '../support/test-directory.mjs';
import { launchSpeechWorker, localSpeech } from '../../apps/runtime-service/dist/speech/local.js';
import { serveSpeech } from '../../apps/runtime-service/dist/speech/server.js';
import { modelArguments, models, cli } from '../../apps/runtime-service/dist/speech/catalog.js';
import { segments } from '../../apps/runtime-service/dist/speech/macos.js';
import {
  openTranscription,
  transcribeFile,
  synthesizeSpeech,
  pcmWave,
} from '@hi-harness/plugin-sdk';

test('Runtime speech binds IPv4 loopback, authenticates every route and rotates credentials after shutdown', async (t) => {
  const root = await testDirectory('worker-');
  const first = await launchSpeechWorker(root);
  t.after(() => first.close());
  assert.equal(new URL(first.origin).hostname, '127.0.0.1');
  assert.notEqual(first.pid, process.pid);
  for (const path of [
    '/healthz',
    '/v1/audio/speech',
    '/v1/audio/transcriptions',
    '/v1/audio/transcriptions/stream',
  ]) {
    for (const headers of [{}, { authorization: 'Bearer ' + randomUUID() }]) {
      const response = await fetch(first.origin + path, {
        headers,
        method: path === '/healthz' ? 'GET' : 'POST',
      });
      assert.equal(response.status, 401);
    }
  }
  assert.deepEqual(
    await (await fetch(first.origin + '/healthz', { headers: first.headers })).json(),
    { status: 'ok' },
  );
  await first.close();
  await assert.rejects(fetch(first.origin + '/healthz'));
  const second = await launchSpeechWorker(root);
  t.after(() => second.close());
  assert.equal((await fetch(second.origin + '/healthz', { headers: first.headers })).status, 401);
  assert.equal(
    (
      await fetch(second.origin + '/v1/audio/speech', {
        method: 'POST',
        headers: second.headers,
        body: JSON.stringify({ model: '../outside', input: 'hello' }),
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await fetch(second.origin + '/v1/audio/transcriptions', {
        method: 'POST',
        headers: second.headers,
        body: 'wrong',
      })
    ).status,
    400,
  );
});

test('OpenAI audio transport sends multipart input and WAV output, streams ordered chunks and cancels', async (t) => {
  const token = randomUUID();
  const audio = pcmWave(Buffer.from([1, 0, 2, 0]), 16000);
  let closed = 0;
  const server = await serveSpeech(
    {
      async transcribe(model, bytes) {
        assert.equal(model, 'sense-voice');
        assert.deepEqual(bytes, audio);
        return 'transcript';
      },
      async synthesize(model, text) {
        assert.equal(model, 'vits');
        assert.equal(text, 'Read this');
        return audio;
      },
      async stream() {
        let size = 0;
        return {
          async push(data) {
            size += data.length;
            return 'partial ' + size;
          },
          async finish() {
            return 'final ' + size;
          },
          close() {
            closed++;
          },
        };
      },
    },
    token,
  );
  t.after(() => server.close());
  const config = {
    model: 'sense-voice',
    local: true,
    baseUrl: 'http://127.0.0.1:' + server.port + '/v1',
    headers: { authorization: 'Bearer ' + token },
  };
  const signal = AbortSignal.timeout(10000);
  assert.equal(
    await transcribeFile(config, audio, 'sample.wav', 'audio/wav', signal),
    'transcript',
  );
  assert.deepEqual(
    await synthesizeSpeech({ ...config, model: 'vits' }, 'Read this', signal),
    audio,
  );
  const stream = await openTranscription({ ...config, model: 'zipformer' }, signal);
  await stream.push(Buffer.alloc(4));
  assert.equal(stream.text(), 'partial 4');
  await stream.push(Buffer.alloc(2));
  assert.equal(await stream.finish(), 'final 6');
  assert.equal(closed, 1);
  const cancelled = await openTranscription({ ...config, model: 'zipformer' }, signal);
  cancelled.close();
  await assert.rejects(cancelled.push(Buffer.alloc(4)));
  await server.close();
  assert.equal(closed, 2);
});

test('Runtime model layout handles official VITS and Zipformer pairs and rejects incomplete and ambiguous models', async () => {
  const dir = await testDirectory('speech-layout-');
  async function files(...names) {
    for (const name of names) await writeFile(join(dir, name), 'layout only');
  }
  await files('tokens.txt', 'vits-aishell3.onnx', 'vits-aishell3.int8.onnx');
  await assert.rejects(modelArguments('vits', dir));
  await files('lexicon.txt');
  const vits = await modelArguments('vits', dir);
  assert.equal(vits[0], '--vits-model=' + join(dir, 'vits-aishell3.onnx'));
  assert.ok(vits.some((a) => a.startsWith('--vits-lexicon=')));
  await assert.rejects(modelArguments('sense-voice', dir));
  await files('encoder-epoch-99-avg-1.int8.onnx', 'decoder-epoch-99-avg-1.int8.onnx');
  await assert.rejects(modelArguments('zipformer', dir));
  await files('joiner-epoch-99-avg-1.int8.onnx', 'decoder-epoch-99-avg-1.onnx');
  const zip = await modelArguments('zipformer', dir);
  assert.ok(zip[1].endsWith('decoder-epoch-99-avg-1.onnx'));
  await files('base-encoder.int8.onnx', 'base-decoder.int8.onnx', 'small-tokens.txt');
  await assert.rejects(modelArguments('whisper-base', dir));
  await files('base-tokens.txt', 'small-encoder.onnx', 'small-decoder.onnx');
  for (const model of ['whisper-base', 'whisper-small']) {
    assert.ok((await modelArguments(model, dir)).includes('--whisper-task=transcribe'));
  }
  const pcm = Buffer.alloc(65 * 32000 + 2);
  const parts = segments(pcm, true);
  assert.equal(parts.length, 3);
  assert.ok(parts.every((p) => p.length % 2 === 0 && p.length <= 29 * 32000));
  assert.deepEqual(Buffer.concat(parts), pcm);
  await files(
    'model.int8.onnx',
    'voices.bin',
    'lexicon-zh.txt',
    'lexicon-us-en.txt',
    'phone-zh.fst',
  );
  await assert.rejects(modelArguments('kokoro', dir));
  await mkdir(join(dir, 'espeak-ng-data'));
  await files(
    ...['phontab', 'phonindex', 'phondata', 'intonations'].map((name) => 'espeak-ng-data/' + name),
  );
  const kokoro = await modelArguments('kokoro', dir);
  assert.ok(kokoro.includes('--sid=3') && kokoro.some((a) => a.startsWith('--tts-rule-fsts=')));
});

test(
  'Model selection shares a lazy worker and owns its lifetime',
  { skip: process.platform !== 'darwin' || process.arch !== 'arm64' },
  async (t) => {
    const dir = await testDirectory('speech-manager-');
    const root = join(dir, 'speech-resources'),
      bin = join(root, cli.folder, 'bin'),
      model = join(root, models.vits.folder);
    const manager = localSpeech(dir);
    t.after(() => manager.close());
    await assert.rejects(manager.connection('vits'));
    await mkdir(bin, { recursive: true });
    await mkdir(model, { recursive: true });
    await writeFile(join(bin, 'sherpa-onnx-offline-tts'), 'layout only', { mode: 0o700 });
    for (const name of ['model.onnx', 'tokens.txt', 'lexicon.txt'])
      await writeFile(join(model, name), 'layout only');
    const [a, b] = await Promise.all([manager.connection('vits'), manager.connection('vits')]);
    assert.equal(a.baseUrl, b.baseUrl);
    const health = new URL('/healthz', a.baseUrl);
    assert.equal((await fetch(health, { headers: b.headers })).status, 200);
    await manager.close();
    await assert.rejects(fetch(health, { headers: a.headers }));
    await assert.rejects(manager.connection('vits'));
  },
);

test('Runtime downloads are shared and wrong digests never publish a speech engine', async (t) => {
  const root = await testDirectory('speech-integrity-');
  const resources = new SpeechResources(root);
  t.after(() => resources.close());
  const download = t.mock.method(globalThis, 'fetch', async (url) => {
    const response = new Response(new Uint8Array(15399));
    Object.defineProperty(response, 'url', { value: url });
    return response;
  });
  const results = await Promise.all([
    resources.request('zipformer', true),
    resources.request('zipformer', true),
  ]);
  assert.deepEqual(
    results.map((item) => item.state),
    ['downloading', 'downloading'],
  );
  let status;
  for (let i = 0; i < 100; ++i) {
    status = await resources.request('zipformer');
    if (status.state === 'failed') break;
    await delay(10);
  }
  assert.equal(status.error, 'verification');
  assert.equal(download.mock.callCount(), 1);
  assert.deepEqual(await readdir(root), []);
});
