import assert from 'node:assert/strict';
import test from 'node:test';

test('speech sessions use the same plugin routes for Runtime audio and keep Apple audio on the device', async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const calls: unknown[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      addEventListener() {},
      webkit: {
        messageHandlers: {
          hh: {
            async postMessage(message: unknown) {
              calls.push(message);
              return {};
            },
          },
        },
      },
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const { speechSession } = await import('./speech-client.js');
  const input = speechSession('openai-asr');
  const output = speechSession('openai-tts');
  const apple = {
    provider: 'macos',
    model: 'dictation',
    language: 'zh-CN',
    translate: false,
  } as const;
  const device = speechSession('openai-asr', apple);
  const voice = speechSession('openai-tts', { provider: 'macos', model: 'say', voice: 'Samantha' });
  await input('/capture/start', { mode: 'dictation' });
  await output('/speech/start', { text: 'hello' });
  await device('/capture/start', { mode: 'realtime' });
  await voice('/speech/start', { text: 'hello' });
  await input('/capture/cancel', { id: 'runtime' });
  await device('/capture/cancel', { id: 'system' });
  assert.deepEqual(calls, [
    {
      method: 'chatRequest',
      path: '/v1/plugins/openai-asr/http/capture/start',
      verb: 'POST',
      identity: null,
      body: { mode: 'dictation' },
    },
    {
      method: 'chatRequest',
      path: '/v1/plugins/openai-tts/http/speech/start',
      verb: 'POST',
      identity: null,
      body: { text: 'hello' },
    },
    {
      method: 'deviceSpeech',
      path: '/capture/start',
      body: { mode: 'realtime' },
      device: apple,
      identity: null,
    },
    {
      method: 'deviceSpeech',
      path: '/speech/start',
      body: { text: 'hello' },
      device: { provider: 'macos', model: 'say', voice: 'Samantha' },
      identity: null,
    },
    {
      method: 'chatRequest',
      path: '/v1/plugins/openai-asr/http/capture/cancel',
      verb: 'POST',
      identity: null,
      body: { id: 'runtime' },
    },
    { method: 'deviceSpeech', path: '/capture/cancel', identity: null, body: { id: 'system' } },
  ]);
});
