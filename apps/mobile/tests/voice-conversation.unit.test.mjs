import assert from 'node:assert/strict';
import test from 'node:test';
import { LiveSpeechSession } from '@hi-harness/client-sdk/live-voice';
import {
  voiceAudio,
  voiceService,
  liveAvailable,
  MicrophoneDenied,
} from '../dist/features/chat/voice-audio.js';

const hooks = {
  voice: () => ({ enabled: false }),
  history: () => [],
  progress: () => undefined,
  phase() {},
  stop() {},
  level() {},
  captions() {},
  proposal() {},
};
test('phone availability requires a ready voice model', async () => {
  for (const live of ['disabled', 'setup', 'ready']) {
    assert.equal(
      await liveAvailable({
        async pluginRequest(...args) {
          assert.deepEqual(args, ['openai-live', 'GET', '/capabilities']);
          return { live };
        },
      }),
      live === 'ready',
    );
  }
});
test('iOS grants local input before any Live request, including a late permission response', async () => {
  for (const granted of [true, false]) {
    const calls = [];
    const permission = Promise.withResolvers();
    const native = {
      uuid: () => 'audio',
      permission: () => permission.promise,
      async open() {
        calls.push('open');
      },
      async interrupt() {},
      async close() {},
    };
    const session = new LiveSpeechSession(
      hooks,
      voiceAudio(native),
      voiceService(
        {
          async pluginRequest() {
            calls.push('network');
          },
        },
        native,
        'zh-CN',
      ),
    );
    const start = session.start();
    assert.deepEqual(calls, []);
    if (granted) await session.end();
    permission.resolve(granted);
    if (granted) await start;
    else await assert.rejects(start, MicrophoneDenied);
    await session.end();
    assert.deepEqual(calls, []);
  }
});
test('iOS PCM round trip, per-call ownership and playback interruption', async () => {
  const calls = [];
  const pcm = Buffer.from([255, 254, 0, 1, 2, 3, 254, 255]).toString('base64');
  const native = {
    uuid: () => 'input',
    permission: async () => true,
    async open(id) {
      calls.push(['open', id]);
    },
    async read(id) {
      calls.push(['read', id]);
      return { pcm, playing: true };
    },
    async play(id, data) {
      calls.push(['play', id, data]);
    },
    async interrupt(id) {
      calls.push(['stop', id]);
    },
    async close(id) {
      calls.push(['close', id]);
    },
  };
  const audio = voiceAudio(native);
  await audio.open(new AbortController().signal);
  const block = await audio.read();
  assert.equal(block.playing, true);
  assert.equal(audio.encode(block.bytes), pcm);
  await audio.play(pcm);
  audio.interrupt();
  audio.close();
  assert.deepEqual(calls, [
    ['open', 'input'],
    ['read', 'input'],
    ['play', 'input', pcm],
    ['stop', 'input'],
    ['close', 'input'],
  ]);
});
test('cancelling the iOS call while the connection starts ends the same remote call once', async () => {
  const calls = [];
  const connected = Promise.withResolvers();
  const native = {
    uuid: () => 'test',
    permission: async () => true,
    async open() {
      calls.push('capture');
    },
    async read() {
      return { pcm: '', playing: false };
    },
    async interrupt() {},
    async close() {
      calls.push('close');
    },
  };
  const client = {
    async pluginRequest(id, method, path, body) {
      assert.equal(id, 'openai-live');
      assert.equal(method, 'POST');
      calls.push(path);
      if (path === '/live/start') {
        assert.deepEqual(body, { id: 'test', locale: 'zh-CN', prior: [] });
        await connected.promise;
      }
      if (path === '/live/end') {
        assert.deepEqual(body, { id: 'test' });
        return { confirmed: true, captions: [] };
      }
      return {};
    },
  };
  const session = new LiveSpeechSession(
    hooks,
    voiceAudio(native),
    voiceService(client, native, 'zh-CN'),
  );
  await session.start();
  const end = session.end();
  connected.resolve();
  assert.equal(await end, true);
  assert.equal(await session.end(), true);
  assert.deepEqual(calls, ['capture', '/live/start', 'close', '/live/end']);
});

test(
  'buffered iOS speech catches up even when each network exchange produces 200 ms of new input',
  { timeout: 5000 },
  async (t) => {
    const connected = Promise.withResolvers();
    const frames = [];
    const input = Buffer.alloc(9600);
    for (let i = 0; i < input.length; i += 2)
      input.writeInt16LE(Math.round(5200 * Math.sin(i * 0.05)), i);
    const native = {
      uuid: () => 'delayed',
      permission: async () => true,
      async open() {},
      async close() {},
      async interrupt() {},
      async read() {
        return { pcm: input.toString('base64'), playing: false };
      },
    };
    let reads = 0;
    const audio = voiceAudio(native);
    const session = new LiveSpeechSession(
      hooks,
      {
        ...audio,
        async read() {
          const data = await audio.read();
          if (++reads === 1) setImmediate(() => connected.resolve());
          return data;
        },
      },
      voiceService(
        {
          async pluginRequest(id, method, path, body) {
            if (path === '/live/start') {
              await connected.promise;
              return {};
            }
            if (path === '/live/end') return { confirmed: true, captions: [] };
            frames.push(Buffer.from(body.audio, 'base64').length);
            return { audio: '', captions: [], busy: false };
          },
        },
        native,
        'zh-CN',
      ),
    );
    try {
      await session.start();
      await t.waitFor(() => assert.ok(frames.length >= 4), { timeout: 2000, interval: 10 });
      assert.equal(
        frames.slice(0, 4).reduce((total, n) => total + n, 0),
        5 * input.length,
      );
      assert.equal(frames[3], input.length);
      assert.ok(frames.every((n) => n <= 48000));
    } finally {
      await session.end();
    }
  },
);
