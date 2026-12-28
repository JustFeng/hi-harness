import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  createChatClient,
  runtimeSpeechAudio,
  speechInput,
  speechOutput,
  speechSegments,
  startRuntimeDictation,
} from '../dist/index.js';

test('speech services use the scoped transport independently and reject desktop providers', async () => {
  const client = createChatClient({
    async request(path) {
      if (path === '/v1/plugins/openai-asr/http/capabilities')
        return {
          dictation: true,
          realtime: true,
          sampleRate: 16000,
          device: { provider: 'macos' },
        };
      if (path === '/v1/plugins/openai-tts/http/capabilities')
        return { available: true, model: 'vits' };
      assert.fail(path);
    },
  });
  await assert.rejects(speechInput(client));
  assert.deepEqual(await speechOutput(client), { model: 'vits' });
  const older = {
    pluginRequest: async () => ({ dictation: true, realtime: false, sampleRate: 24000 }),
  };
  assert.deepEqual(await speechInput(older), { realtime: false, sampleRate: 24000 });
  await assert.rejects(speechOutput(older));
});

test('cancel while starting a recording discards pending audio and releases a late ID', async () => {
  const start = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  const client = {
    async pluginRequest(id, method, path, body) {
      if (path === '/capture/start') {
        assert.deepEqual(body, { mode: 'dictation', locale: 'zh-CN' });
        return start.promise;
      }
      assert.equal(path, '/capture/cancel');
      cancelled.resolve(body);
    },
  };
  const capture = startRuntimeDictation(
    client,
    { realtime: false, sampleRate: 24000 },
    'zh-CN',
    assert.fail,
    assert.fail,
  );
  capture.push('AAA=');
  capture.cancel();
  start.resolve({ id: 'late', sampleRate: 24000 });
  assert.deepEqual(await cancelled.promise, { id: 'late' });
  assert.equal(await capture.finish(), undefined);
});

test('a changed sample rate cancels the take before uploading any PCM', async () => {
  const routes = [];
  const client = {
    async pluginRequest(id, method, path) {
      routes.push(path);
      return { id: 'id', sampleRate: 16000 };
    },
  };
  let errors = 0;
  const capture = startRuntimeDictation(
    client,
    { realtime: true, sampleRate: 24000 },
    'en-US',
    assert.fail,
    () => errors++,
  );
  capture.push('AAA=');
  assert.equal(await capture.finish(), undefined);
  assert.equal(errors, 1);
  assert.deepEqual(routes, ['/capture/start', '/capture/cancel']);
});

test('read-aloud joins multiple blocks without changing WAV or MP3 bytes', async () => {
  const id = randomUUID();
  const bytes = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(48001, 127)]);
  const client = {
    async pluginRequest(plugin, method, path, body) {
      assert.equal(plugin, 'openai-tts');
      assert.equal(body.id, id);
      if (path === '/speech/start') return { id, bytes: bytes.length };
      assert.equal(path, '/speech/read');
      const next = Math.min(body.offset + 48000, bytes.length);
      return {
        audio: bytes.subarray(body.offset, next).toString('base64'),
        next,
        done: next === bytes.length,
      };
    },
  };
  const audio = await runtimeSpeechAudio(client, id, 'test', new AbortController().signal);
  assert.deepEqual(Buffer.from(audio, 'base64'), bytes);
  const text = '中'.repeat(3899) + '😀' + 'a'.repeat(4000);
  const parts = Array.from(speechSegments(text));
  assert.equal(parts.join(''), text);
  assert.ok(parts.every((part) => part.isWellFormed() && part.length <= 3900));
});

test('stopping synthesis cancels on the same client and never reads a late clip', async () => {
  const abort = new AbortController();
  const start = Promise.withResolvers();
  const id = randomUUID();
  const requests = [];
  const client = {
    async pluginRequest(plugin, method, path, body) {
      requests.push([path, body.id]);
      if (path === '/speech/start') return start.promise;
      assert.equal(path, '/speech/cancel');
    },
  };
  const action = runtimeSpeechAudio(client, id, 'test', abort.signal);
  abort.abort();
  assert.deepEqual(requests.at(-1), ['/speech/cancel', id]);
  start.resolve({ id, bytes: 12 });
  await assert.rejects(action, /cancelled/);
  assert.ok(requests.every(([path]) => path !== '/speech/read'));
});
