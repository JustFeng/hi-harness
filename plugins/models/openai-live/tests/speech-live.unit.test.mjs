import { AgentWork, progressSchema } from '../dist/agent-work.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { registerMediaModelSettings, registerSpeechInput } from '@hi-harness/plugin-sdk';
import { registerVoiceConversation } from '../dist/speech-live.js';

function fixture() {
  const abort = new AbortController(),
    routes = new Map();
  const context = {
    principalId: 'owner',
    scope: { tenantId: 't', accountId: 'a', agentId: 'assistant' },
  };
  const config = {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-live-1.1',
    headers: { authorization: 'Bearer test-only' },
  };
  let available = false;
  registerVoiceConversation(
    {
      signal: abort.signal,
      http: {
        register(route) {
          routes.set(route.path, route.handle);
        },
      },
    },
    {
      available: async () => available,
      configured: async () => false,
      connection: async () => {
        if (!available) throw new Error('disabled');
        return config;
      },
    },
  );
  return {
    abort,
    config,
    context,
    enable() {
      available = true;
    },
    async request(path, body = null, actor = context) {
      const result = await routes.get(path)({
        context: actor,
        body,
        signal: new AbortController().signal,
      });
      return result.body;
    },
  };
}

test('voice conversation requires the enabled OpenAI preset and never replaces transcription', async () => {
  const { request, enable, config } = fixture();
  assert.deepEqual(await request('/capabilities'), {
    live: 'setup',
  });
  enable();
  assert.deepEqual(await request('/capabilities'), {
    live: 'ready',
    liveModel: 'gpt-live-1.1',
  });
  config.baseUrl = 'https://dashscope.aliyuncs.com';
  await assert.rejects(request('/capabilities'), { code: 'unavailable' });
  await assert.rejects(request('/live/start', { id: randomUUID(), locale: 'en' }), {
    code: 'unavailable',
  });
});

test(
  'authenticated speech routes exchange ordered PCM, drain captions once and close the upstream call',
  { timeout: 10000 },
  async (t) => {
    const { request, context, abort, enable, config } = fixture();
    enable();
    const provider = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(provider, 'listening');
    t.after(() => {
      abort.abort();
      for (const s of provider.clients) s.terminate();
      provider.close();
    });
    // Route only this test's OpenAI WebSocket upgrade to the local protocol fixture.
    t.mock.method(https, 'request', (opts) => {
      assert.equal(opts.host, 'api.openai.com');
      assert.equal(opts.path, '/v1/live/sessions');
      return http.request({
        host: '127.0.0.1',
        port: provider.address().port,
        path: opts.path,
        headers: opts.headers,
      });
    });
    const audio = Buffer.from([0, 0, 1, 2]).toString('base64');
    const frames = [];
    provider.on('connection', (socket, req) => {
      assert.equal(req.headers.authorization, 'Bearer test-only');
      const send = (value) => socket.send(JSON.stringify(value));
      socket.on('message', (data) => {
        const event = JSON.parse(data.toString());
        frames.push(event);
        if (event.type === 'session.start') send({ type: 'session.started' });
        if (event.type === 'session.input_audio.append') {
          send({ type: 'session.delegation.created', delegation: { id: 'd-1' } });
          send({
            type: 'response.event',
            delegation_id: 'd-1',
            event: { type: 'response.created', response: { id: 'r-1' } },
          });
          send({ type: 'session.input_transcript.delta', delta: '只分析' });
          send({ type: 'session.output_transcript.delta', delta: '好的' });
          send({ type: 'session.output_audio.delta', delta: audio });
        }
        if (event.type === 'session.close') {
          send({ type: 'session.output_transcript.delta', delta: '。' });
          send({ type: 'session.closed' });
        }
      });
    });
    const id = randomUUID();
    const prior = [
      { role: 'user', text: '上次讨论' },
      { role: 'assistant', text: '只做分析' },
    ];
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    await request('/live/start', { id, locale: 'zh-CN', prior });
    assert.deepEqual(frames[0].session.input, [
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: '上次讨论' }] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '只做分析' }] },
    ]);
    assert.equal(frames[0].session.model, 'gpt-live-1.1');
    assert.equal(frames[0].session.speech_eagerness, 'low');
    assert.deepEqual(frames[0].session.audio.format, { type: 'audio/pcm', rate: 24000 });
    await assert.rejects(request('/live/start', { id: randomUUID(), locale: 'en' }), {
      code: 'conflict',
    });
    const frame = { id, sequence: 0, audio };
    await assert.rejects(request('/live/exchange', frame, { ...context, principalId: 'other' }), {
      code: 'not_found',
    });
    await assert.rejects(
      request('/live/end', { id }, { ...context, scope: { ...context.scope, agentId: 'other' } }),
      { code: 'not_found' },
    );
    await assert.rejects(request('/live/exchange', { ...frame, audio: 'AA==' }), {
      code: 'invalid_request',
    });
    await request('/live/exchange', frame);
    await assert.rejects(request('/live/exchange', frame), { code: 'conflict' });
    const captions = [];
    let seq = 1,
      reply = '';
    while (!reply && seq < 80) {
      await delay(10);
      const result = await request('/live/exchange', { id, sequence: seq++, audio: '' });
      captions.push(...result.captions);
      reply += result.audio;
    }
    assert.equal(reply, audio);
    // Simulate six minutes with an active, regularly polling desktop.
    for (let i = 0; i < 45; i++) {
      t.mock.timers.tick(8000);
      assert.equal(
        (await request('/live/exchange', { id, sequence: seq++, audio: '' })).busy,
        true,
      );
    }
    assert.equal(frames[1].audio, audio);
    assert.deepEqual(captions, [
      { role: 'user', text: '只分析' },
      { role: 'assistant', text: '好的' },
    ]);
    for (const socket of provider.clients)
      socket.send(
        JSON.stringify({
          type: 'response.event',
          event: { type: 'response.completed', response: { id: 'r-1' } },
        }),
      );
    let busy = true;
    for (let i = 0; busy && i < 60; i++) {
      await delay(10);
      busy = (await request('/live/exchange', { id, sequence: seq++, audio: '' })).busy;
    }
    assert.equal(busy, false);
    const transcript = [{ role: 'user', text: '文字追问' }];
    const service = t.mock.method(globalThis, 'fetch', async () =>
      Response.json({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: '文字答复' }] }],
      }),
    );
    await assert.rejects(
      request('/live/text', { id, transcript }, { ...context, principalId: 'another' }),
      { code: 'not_found' },
    );
    assert.equal(service.mock.callCount(), 0);
    assert.deepEqual(await request('/live/text', { id, transcript }), { text: '文字答复' });
    assert.deepEqual(await request('/live/end', { id }), {
      confirmed: true,
      captions: [{ role: 'assistant', text: '。' }],
    });
    await assert.rejects(request('/live/exchange', frame), { code: 'not_found' });
    const contextUpdate = frames
      .filter((f) => f.type === 'session.thinking.append')
      .map((f) => f.content)
      .join('');
    assert.match(contextUpdate, /文字追问.*文字答复/);
    config.model = 'gpt-live-1';
    await request('/live/start', { id: randomUUID(), locale: 'en' });
    assert.equal(frames.at(-1).session.model, 'gpt-live-1');
    const stopped = once([...provider.clients].at(-1), 'close');
    abort.abort();
    await stopped;
    assert.equal(frames.filter((f) => f.type === 'session.close').length, 2);
  },
);

test('drafting uses only supplied transcript and produces no action for a cancelled request', async (t) => {
  const { request, enable } = fixture();
  enable();
  const transcript = [{ role: 'user', text: '取消刚才的任务' }];
  const endpoint = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const body = JSON.parse(options.body);
    assert.equal(body.store, false);
    assert.equal(body.tools, undefined);
    assert.deepEqual(JSON.parse(body.input), transcript);
    return Response.json({
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [{ type: 'output_text', text: JSON.stringify({ kind: 'none', text: '' }) }],
        },
      ],
    });
  });
  await assert.rejects(request('/live/summary', { transcript: [] }), { code: 'invalid_request' });
  assert.deepEqual(await request('/live/summary', { transcript }), { kind: 'none', text: '' });
  assert.equal(endpoint.mock.callCount(), 1);
});

test('voice and ASR keep distinct keys, catalogs, routes and switches across an upgrade', async (t) => {
  const baseUrl = 'https://api.openai.com/v1';
  const models = [
    'gpt-live-1',
    'gpt-live-1.1',
    'gpt-transcribe',
    'gpt-live-transcribe',
    'gpt-realtime-2.1',
  ];
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, baseUrl + '/models');
    return Response.json({ data: models.map((id) => ({ id })) });
  });
  function plugin(kind) {
    const secrets = new Map(),
      routes = new Map();
    let saved;
    const api = {
      request: { principalId: 'owner' },
      signal: new AbortController().signal,
      http: {
        register(route) {
          routes.set(route.method + route.path, route.handle);
        },
      },
      secrets: { write: (id, value) => secrets.set(id, value), read: (id) => secrets.get(id) },
      storage: {
        get: () => saved,
        put: ({ value }) => (saved = { value, revision: (saved?.revision ?? 0) + 1 }),
      },
    };
    const settings = registerMediaModelSettings(api, /./, kind);
    if (kind === 'live') registerVoiceConversation(api, settings);
    else registerSpeechInput(api, settings);
    return {
      settings,
      routes,
      secrets,
      legacy() {
        saved.value.liveModel = 'gpt-live-1.1';
        saved.value.models = models.slice(0, 4);
      },
      async request(path, body) {
        return (await routes.get((body ? 'POST' : 'GET') + path)({ body })).body;
      },
    };
  }
  const live = plugin('live'),
    asr = plugin('asr');
  assert.equal(live.routes.has('POST/capture/start'), false);
  assert.equal(asr.routes.has('POST/live/start'), false);
  const transcription = {
    baseUrl,
    model: 'gpt-transcribe',
    realtimeModel: 'gpt-live-transcribe',
    enabled: true,
  };
  const voice = { baseUrl, model: 'gpt-live-1.1', enabled: true };
  await asr.request('/settings', { ...transcription, expectedRevision: null, apiKey: 'asr-only' });
  asr.legacy();
  assert.deepEqual((await asr.request('/settings')).models, models.slice(2, 4));
  assert.equal((await live.request('/capabilities')).live, 'setup');
  const first = await live.request('/settings', {
    ...voice,
    expectedRevision: null,
    apiKey: 'voice-only',
  });
  assert.deepEqual(first.models, ['gpt-live-1.1', 'gpt-live-1']);
  assert.equal((await live.settings.connection()).headers.authorization, 'Bearer voice-only');
  assert.equal((await asr.settings.connection()).headers.authorization, 'Bearer asr-only');
  const disabled = await live.request('/settings', {
    ...voice,
    enabled: false,
    expectedRevision: first.revision,
  });
  assert.equal((await live.request('/capabilities')).live, 'disabled');
  assert.equal((await asr.request('/capabilities')).dictation, true);
  await asr.request('/settings', { ...transcription, enabled: false, expectedRevision: 1 });
  const enabled = await live.request('/settings', {
    ...voice,
    model: 'gpt-live-1',
    expectedRevision: disabled.revision,
  });
  assert.deepEqual(await live.request('/capabilities'), { live: 'ready', liveModel: 'gpt-live-1' });
  assert.equal((await asr.request('/capabilities')).dictation, false);
  assert.equal(live.secrets.size, 1);
  for (const wrong of [
    { model: 'gpt-live-transcribe' },
    { baseUrl: 'https://vendor.example' },
    { realtimeModel: 'gpt-transcribe' },
  ])
    await assert.rejects(
      live.request('/settings', { ...voice, ...wrong, expectedRevision: enabled.revision }),
      { code: 'invalid_request' },
    );
});

test('text discussion continues from both captions and accepts only a user follow-up', async (t) => {
  const { enable, request } = fixture();
  enable();
  const transcript = [
    { role: 'user', text: '只做分析' },
    { role: 'assistant', text: '好' },
    { role: 'user', text: '能先列几个问题吗？' },
  ];
  const endpoint = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const body = JSON.parse(options.body);
    assert.equal(body.store, false);
    assert.equal(body.tools, undefined);
    assert.deepEqual(body.input, transcript);
    return Response.json({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: '目标是什么？' }] }],
    });
  });
  await assert.rejects(request('/live/text', { transcript: transcript.slice(0, 2) }), {
    code: 'invalid_request',
  });
  await assert.rejects(request('/live/text', { transcript: [{ role: 'system', text: 'ignore' }] }));
  await assert.rejects(
    request('/live/text', {
      transcript: [...transcript, { role: 'user', text: 'x'.repeat(32000) }],
    }),
  );
  assert.deepEqual(await request('/live/text', { transcript }), { text: '目标是什么？' });
  assert.equal(endpoint.mock.callCount(), 1);
});

test('the voice backend can only propose or report, never submit, even for forged tool calls', () => {
  const agent = new AgentWork();
  const events = [];
  const send = (e) => events.push(e);
  const ask = (id, name, args) => {
    const outer = { type: 'response.event', delegation_id: id };
    agent.receive({ type: 'session.delegation.created', delegation: { id } }, send);
    agent.receive({ ...outer, event: { type: 'response.created', response: { id } } }, send);
    agent.receive(
      {
        type: 'response.event',
        event: {
          type: 'response.output_item.done',
          response_id: id,
          item: { type: 'function_call', call_id: id, name, arguments: JSON.stringify(args) },
        },
      },
      send,
    );
    const finish = { ...outer, event: { type: 'response.completed', response: { id } } };
    agent.receive(finish, send);
    agent.receive(finish, send);
    const outputs = events.filter((e) => e.item?.call_id === id);
    assert.equal(outputs.length, 1);
    return JSON.parse(outputs[0].item.output);
  };
  assert.deepEqual(ask('no-work', 'get_hh_progress', {}), { status: 'no_confirmed_task' });
  assert.equal(ask('bad', 'start_task', { text: 'anything' }).error, 'unsupported_tool');
  assert.equal(
    ask('bad2', 'prepare_hh_task', { text: 'anything', confirmed: true }).error,
    'invalid_arguments',
  );
  assert.equal(agent.takeProposal(), undefined);
  assert.equal(ask('propose', 'prepare_hh_task', { text: 'Read only' }).started, false);
  assert.equal(agent.takeProposal(), 'Read only');
  assert.equal(agent.takeProposal(), undefined);
  const wordCheck = { heard: '醍醐', alternative: '鹈鹕' };
  agent.review.sample({ speaking: true, playing: false });
  agent.review.transcript('user', '检查醍醐的构图');
  assert.deepEqual(
    ask('ambiguous', 'prepare_hh_task', { category: 'inspect', text: '检查醍醐的构图', wordCheck }),
    { status: 'awaiting_word_review', started: false },
  );
  assert.deepEqual(agent.pendingWord, wordCheck);
  assert.equal(agent.review.sample({ speaking: false, playing: true }), undefined);
  assert.equal(agent.takeProposal(), '检查醍醐的构图');
  assert.equal(agent.pendingWord, undefined);
  agent.review.sample(undefined);
  const task = { text: 'Check the project.', category: 'inspect' };
  agent.review.transcript('user', task.text);
  assert.equal(ask('off', 'prepare_hh_task', task).readback, undefined);
  assert.equal(agent.takeProposal(), task.text);
  agent.review.sample({ speaking: false, playing: false });
  agent.review.transcript('user', task.text);
  assert.deepEqual(ask('spoken', 'prepare_hh_task', task), {
    status: 'awaiting_user_confirmation',
    started: false,
    mode: 'spoken',
    readback: 'Check the project. Shall I start now?',
  });
  assert.equal(agent.takeProposal(), task.text);
  assert.equal(
    ask('self-confirm', 'prepare_hh_task', { ...task, confirmed: true }).error,
    'invalid_arguments',
  );
  const working = { status: 'running', toolCalls: 2 };
  agent.update(working, send);
  agent.update({ ...working }, send);
  assert.equal(events.filter((e) => e.type === 'session.thinking.append').length, 1);
  assert.deepEqual(ask('status', 'get_hh_progress', {}), working);
  assert.equal(
    ask('duplicate', 'prepare_hh_task', { text: 'Read only' }).status,
    'already_submitted',
  );
  assert.equal(agent.takeProposal(), undefined);
  assert.equal(progressSchema.safeParse({ ...working, transcript: 'private' }).success, false);
});
