import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { join } from 'node:path';
import { testDirectory } from '../support/test-directory.mjs';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { createPluginHost, registerMediaModelSettings } from '@hi-harness/plugin-sdk';
import { runtime } from '../support/npm-runtime.mjs';

const owner = {
  scope: { tenantId: 'test', accountId: 'owner', agentId: 'default' },
  principalId: 'owner',
  requestId: 'request',
  traceId: 'trace',
};
const device = { provider: 'macos', model: 'dictation', language: 'en-US', translate: false };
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

// Exercise the real private collection, host capabilities and SQLite transaction.
async function fixture(t, inputs, readKey = async (id) => (id === ref ? secret : null)) {
  const storage = await openSqliteStorage(join(await testDirectory('speech-'), 'store.sqlite'));
  const host = createPluginHost({
    storage,
    secrets: () => ({
      read: readKey,
      write: assert.fail,
      delete: assert.fail,
    }),
  });
  t.after(async () => {
    await host.close();
    await storage.close();
  });
  const result = {};
  const grants = [
    'storage:read',
    'storage:write',
    'http:register',
    'secrets:manage',
    'tools:register',
  ];
  for (const kind of Object.keys(inputs)) {
    const id = 'openai-' + kind;
    host.register({
      grants,
      definition: {
        manifest: {
          id,
          kind: 'extension',
          version: '1.0.0',
          contractVersion: 1,
          implementation: 'implemented',
          capabilities: grants,
        },
        async create(api) {
          const settings = registerMediaModelSettings(api, /whisper/, kind, {
            deviceSpeech: kind !== 'image',
          });
          api.tools.register(
            { name: kind, description: kind, inputSchema: { type: 'object' } },
            assert.fail,
            settings.available,
          );
          result[kind] = {
            settings,
            records: api.storage,
            original: () => api.storage.get(owner.principalId),
            request: async (body) =>
              (
                await host.handleHttp(owner, id, body ? 'POST' : 'GET', '/settings', {
                  query: {},
                  body: body ?? null,
                })
              ).body,
          };
        },
      },
    });
  }
  for (const [kind, value] of Object.entries(inputs)) {
    await host.enable(owner, 'openai-' + kind);
    await result[kind].records.put({ id: owner.principalId, expectedRevision: null, value });
  }
  return { ...result, tools: async () => (await host.tools.list(owner)).map((tool) => tool.name) };
}

test('an existing single-provider speech record keeps its key reference through an offline switch', async (t) => {
  const { asr } = await fixture(t, { asr: original });
  assert.equal(await asr.settings.available(), true);
  const response = await asr.request({ enabled: true, expectedRevision: 1, device });
  assert.equal(await asr.settings.available(), false);
  await assert.rejects(asr.settings.connection(), { code: 'unavailable' });
  assert.ok(!JSON.stringify(response).includes(ref) && !JSON.stringify(response).includes(secret));
  assert.equal((await asr.records.list({ limit: 10 })).items.length, 2);
  assert.deepEqual((await asr.original()).value, original);
  assert.equal((await asr.original()).revision, 1);
  const { secretRef, models, verified, ...online } = original;
  await assert.rejects(asr.request({ ...online, expectedRevision: 1 }), { code: 'conflict' });
  await asr.request({ ...online, expectedRevision: response.revision });
  const connection = await asr.settings.connection();
  assert.ok(connection.headers.authorization === 'Bearer ' + secret);
  assert.equal(connection.realtimeModel, 'live');
  const changed = { ...original, model: 'edited-in-1.3.0' };
  await asr.records.put({ id: owner.principalId, expectedRevision: 1, value: changed });
  const next = await asr.request();
  assert.equal(next.model, changed.model);
  assert.deepEqual(next.devices, [device]);
});

test('development speech rows migrate once, keeping the usable provider and the device selection', async (t) => {
  const inactive = { ...original, baseUrl: 'https://other.example.org', enabled: false };
  const missingKey = {
    ...original,
    baseUrl: 'https://missing.example.org',
    secretRef: randomUUID(),
  };
  const ttsProfile = { ...original, model: 'tts-1', voice: 'alloy' };
  const voice = { provider: 'macos', model: 'say', voice: 'Samantha' };
  const { asr, tts } = await fixture(t, {
    asr: {
      enabled: true,
      active: 'online',
      devices: [device],
      online: [inactive, missingKey, original],
    },
    tts: {
      enabled: true,
      active: 'macos',
      devices: [voice],
      online: [{ baseUrl: 'broken' }, ttsProfile],
    },
  });
  const [first, second] = await Promise.all([asr.request(), asr.request()]);
  assert.deepEqual(first, second);
  assert.equal(first.active, 'online');
  assert.equal(first.profiles.length, 3);
  assert.deepEqual((await asr.original()).value, original);
  assert.equal((await asr.original()).revision, 2);
  assert.equal(await asr.settings.available(), true);
  assert.deepEqual(await tts.settings.device(), voice);
  assert.deepEqual((await tts.original()).value, ttsProfile);
  assert.equal((await tts.request()).hasApiKey, true);
  assert.equal((await tts.original()).revision, 2);
});

test('device-only development rows leave 1.3.0 unconfigured', async (t) => {
  const { asr } = await fixture(t, {
    asr: { enabled: true, active: 'macos', devices: [device], online: [] },
  });
  assert.deepEqual(await asr.settings.device(), device);
  assert.equal(await asr.original(), null);
  assert.deepEqual(await asr.settings.device(), device);
});

for (const kind of ['asr', 'tts']) {
  test('invalid ' + kind + ' settings disable only that tool and remain repairable', async (t) => {
    const invalid = { enabled: true, baseUrl: 'invalid', model: 42 };
    const other = kind === 'asr' ? 'tts' : 'asr';
    const fixtureHost = await fixture(t, { [kind]: invalid, [other]: original });
    const item = fixtureHost[kind];
    assert.deepEqual(await fixtureHost.tools(), [other]);
    const warning = await item.request();
    assert.equal(warning.configurationError, 'invalid_speech_settings');
    assert.equal(warning.enabled, false);
    assert.deepEqual((await item.original()).value, invalid);
    await assert.rejects(item.settings.connection(), { code: 'unavailable' });
    const selected =
      kind === 'asr' ? device : { provider: 'macos', model: 'say', voice: 'Samantha' };
    const repaired = await item.request({
      enabled: true,
      expectedRevision: warning.revision,
      device: selected,
    });
    assert.equal(repaired.configurationError, undefined);
    assert.deepEqual(await item.settings.device(), selected);
    assert.deepEqual(await fixtureHost.tools(), [other]);
  });
}
test('the speech recovery policy does not suppress unrelated model configuration errors', async (t) => {
  const { tools } = await fixture(t, { image: { enabled: true } });
  await assert.rejects(tools(), { name: 'ZodError' });
});

test('a secret store failure is not classified as invalid speech settings', async (t) => {
  const failure = new Error('Secret store unavailable');
  const { tools } = await fixture(t, { asr: original }, async () => {
    throw failure;
  });
  await assert.rejects(tools(), failure);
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
      if (device.provider === 'macos') {
        assert.deepEqual(active.device, device);
        assert.equal(active.realtime, true);
      } else {
        assert.deepEqual(
          active,
          asr ? { dictation: false, realtime: false } : { available: false },
        );
        assert.deepEqual((await call('/settings')).devices[0], device);
      }
      await assert.rejects(
        asr
          ? call('/capture/start', { mode: 'dictation' })
          : call('/speech/start', { id: randomUUID(), text: 'offline only' }),
      );
    }
    await service.restart();
    assert.equal((await call('/capabilities')).device, undefined);
    assert.deepEqual((await call('/settings')).devices[0], candidates.at(-1));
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
    const connected = await call('/capabilities');
    assert.equal(connected.model, asr ? 'live-2' : model);
    assert.equal(connected.baseUrl, undefined);
    assert.equal(connected.headers, undefined);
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
    assert.equal(local.device, undefined);
    assert.deepEqual((await call('/settings')).devices[0], sherpa);
    if (asr) assert.equal(local.realtime, false);
    const runtimeModel = asr ? 'sense-voice' : 'vits';
    await save({ runtimeModel, enabled: true });
    assert.deepEqual((await call('/settings')).devices[0], {
      provider: 'sherpa',
      model: runtimeModel,
    });
    assert.equal((await call('/capabilities')).device, undefined);
    await assert.rejects(call('/resources/install', { model: runtimeModel, path: '/untrusted' }), {
      status: 400,
    });
    await assert.rejects(call('/resources/status', { model: asr ? 'vits' : 'zipformer' }), {
      status: 400,
    });
  }
});
