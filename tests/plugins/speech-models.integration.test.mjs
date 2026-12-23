import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { registerMediaModelSettings } from '@hi-harness/plugin-sdk';
import { runtime } from '../support/npm-runtime.mjs';

test('an existing single-provider speech record keeps its key reference through an offline switch', async () => {
  const ref = randomUUID();
  const secret = randomUUID();
  const original = {
    enabled: true,
    baseUrl: 'https://example.org/v1',
    model: 'whisper-1',
    language: 'en',
    realtimeModel: 'live',
    voice: '',
    secretRef: ref,
    verified: true,
    models: ['whisper-1'],
  };
  let row = { revision: 1, value: original };
  const routes = new Map();
  const api = {
    request: { principalId: 'owner' },
    storage: {
      get: async () => row,
      put: async ({ expectedRevision, value }) => {
        assert.equal(expectedRevision, row.revision);
        row = { revision: row.revision + 1, value };
        return row;
      },
    },
    secrets: {
      read: async (id) => (id === ref ? secret : null),
      write: assert.fail,
      delete: assert.fail,
    },
    http: { register: (route) => routes.set(route.method + route.path, route.handle) },
  };
  const settings = registerMediaModelSettings(api, /whisper/, 'asr', { deviceSpeech: true });
  assert.equal(await settings.available(), true);
  const post = routes.get('POST/settings');
  const device = { provider: 'macos', model: 'dictation', language: 'en-US', translate: false };
  const response = await post({ body: { enabled: true, expectedRevision: 1, device } });
  assert.equal(await settings.available(), false);
  await assert.rejects(settings.connection(), { code: 'unavailable' });
  assert.ok(!JSON.stringify(response).includes(ref) && !JSON.stringify(response).includes(secret));
  assert.deepEqual(row.value.online, [original]);
  const { secretRef, models, verified, ...online } = original;
  await post({ body: { ...online, expectedRevision: 2 } });
  const connection = await settings.connection();
  assert.ok(connection.headers.authorization === 'Bearer ' + secret);
  assert.equal(connection.realtimeModel, 'live');
});

test('speech providers preserve isolated credentials and device settings across service restarts', async (t) => {
  const service = await runtime(t);
  const chat = service.chat();
  const keys = new Map();
  let requests = 0;
  const server = createServer((req, res) => {
    requests++;
    const path = req.url.split(/\/(?:models|audio)\b/)[0];
    if (!keys.has(path) || req.headers.authorization !== 'Bearer ' + keys.get(path)) {
      res.writeHead(403).end();
      return;
    }
    if (req.url.endsWith('/audio/transcriptions')) {
      res.end(JSON.stringify({ text: 'fixture transcription' }));
    } else if (req.url.endsWith('/audio/speech')) {
      res.end(
        Buffer.from('UklGRiYAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQIAAAAAAA==', 'base64'),
      );
    } else {
      res.end(JSON.stringify({ data: [{ id: 'whisper-1' }, { id: 'tts-1' }] }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  for (const id of ['openai-asr', 'openai-tts']) {
    const asr = id === 'openai-asr';
    const call = (path, body) => chat.pluginRequest(id, body ? 'POST' : 'GET', path, body);
    const model = asr ? 'whisper-1' : 'tts-1';
    const online = (index) => ({
      baseUrl: base + '/' + id + index,
      model,
      enabled: true,
      ...(asr ? { language: 'en', realtimeModel: 'live-' + index } : { voice: 'voice-' + index }),
    });
    let revision = null;
    async function save(input) {
      const result = await call('/settings', { expectedRevision: revision, ...input });
      revision = result.revision;
      assert.ok(!Object.hasOwn(result, 'secretRef'));
      for (const key of keys.values()) assert.ok(!JSON.stringify(result).includes(key));
      return result;
    }
    const mac = asr
      ? { provider: 'macos', model: 'dictation', language: 'zh-CN', translate: true }
      : { provider: 'macos', model: 'say', voice: 'Tingting' };
    const sherpa = {
      provider: 'sherpa',
      model: asr ? 'sense-voice' : 'vits',
      path: asr ? '/fixture/model/' : '/fixture/model.onnx',
    };
    await save({ device: mac, enabled: true });
    assert.deepEqual((await call('/capabilities')).device, mac);
    for (const index of [1, 2]) {
      const key = randomUUID();
      keys.set('/' + id + index, key);
      assert.equal((await save({ ...online(index), apiKey: key })).hasApiKey, true);
    }
    const ongoing = asr ? await call('/capture/start', { mode: 'dictation' }) : undefined;
    const before = requests;
    await save({ enabled: true, device: sherpa });
    if (ongoing)
      await assert.rejects(call('/capture/push', { id: ongoing.id, sequence: 0, audio: 'AAA=' }), {
        status: 404,
      });
    await save({ enabled: false, device: sherpa });
    const candidates = asr
      ? [
          { ...mac, model: 'transcription', language: 'en-US', translate: false },
          { ...sherpa, model: 'whisper-base', path: '/models/base' },
          { ...sherpa, model: 'whisper-small', path: '/models/small' },
          { ...sherpa, model: 'zipformer', path: 'C:\\models\\zipformer' },
        ]
      : [{ ...sherpa, model: 'kokoro', path: '/models/kokoro' }];
    for (const device of candidates) {
      await save({ enabled: true, device });
      const active = await call('/capabilities');
      assert.deepEqual(active.device, device);
      if (asr) assert.equal(active.realtime, ['transcription', 'zipformer'].includes(device.model));
      await assert.rejects(
        asr
          ? call('/capture/start', { mode: 'dictation' })
          : call('/speech/start', { id: randomUUID(), text: 'offline only' }),
      );
    }
    await service.restart();
    assert.deepEqual((await call('/capabilities')).device, candidates.at(-1));
    await assert.rejects(
      save({ enabled: true, device: { ...sherpa, model: asr ? 'kokoro' : 'zipformer' } }),
      { status: 400 },
    );
    await assert.rejects(save({ enabled: true, device: { ...sherpa, path: '../wrong' } }), {
      status: 400,
    });
    await save({ enabled: true, device: mac });
    await assert.rejects(save({ enabled: true, device: mac, apiKey: null }), { status: 400 });
    await assert.rejects(
      save({ enabled: true, device: { ...sherpa, model: asr ? 'vits' : 'sense-voice' } }),
      { status: 400 },
    );
    await service.restart();
    const restored = await call('/settings');
    assert.equal(restored.active, 'macos');
    assert.deepEqual(restored.devices, [mac, ...candidates.toReversed(), sherpa]);
    assert.equal(restored.profiles.length, 2);
    assert.ok(restored.profiles.every((item) => item.hasApiKey && item.verified));
    for (const key of keys.values()) assert.ok(!JSON.stringify(restored).includes(key));
    const capabilities = await call('/capabilities');
    assert.deepEqual(capabilities.device, mac);
    if (asr) assert.equal(capabilities.realtime, true);
    await assert.rejects(
      asr
        ? call('/capture/start', { mode: 'dictation' })
        : call('/speech/start', { id: randomUUID(), text: 'device only' }),
    );
    assert.equal(requests, before);
    for (const index of [1, 2]) {
      const result = await save(online(index));
      assert.equal(result.active, 'online');
      assert.equal(result.hasApiKey, true);
      assert.equal(
        result[asr ? 'realtimeModel' : 'voice'],
        asr ? 'live-' + index : 'voice-' + index,
      );
      assert.deepEqual(await call('/models', { baseUrl: online(index).baseUrl }), [model]);
    }
    assert.equal(requests, before + 2);
    if (asr) {
      const active = await call('/capture/start', { mode: 'dictation' });
      await call('/capture/push', { id: active.id, sequence: 0, audio: 'AAA=' });
      assert.equal(
        (await call('/capture/finish', { id: active.id })).text,
        'fixture transcription',
      );
    } else {
      const active = await call('/speech/start', { id: randomUUID(), text: 'test' });
      const result = await call('/speech/read', { id: active.id, offset: 0 });
      assert.ok(
        result.done && Buffer.from(result.audio, 'base64').toString('ascii', 0, 4) === 'RIFF',
      );
    }
    assert.equal(requests, before + 3);
    await save({ device: sherpa, enabled: true });
    const local = await call('/capabilities');
    assert.deepEqual(local.device, sherpa);
    if (asr) assert.equal(local.realtime, false);
  }
});
