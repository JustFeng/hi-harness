import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createGatewayClient, createChatClient } from '../../packages/client-sdk/dist/index.js';
import { sendSyntheticResponse } from '../../packages/harness-adapter/tests/responses-fixture.mjs';
import { piInstallations } from '../fixtures/pi-cli.mjs';

test(
  'a confirmed Live handoff keeps talking while the main chat works and survives hanging up',
  { timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'hh-live-work-'));
    const token = randomUUID(),
      runtimeConfigPath = join(root, 'runtime.json');
    const kind = process.env.HH_NATIVE_CODEX === '1' ? 'codex' : 'pi';
    const finish = Promise.withResolvers();
    const requests = [];
    const model = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      await finish.promise;
      const item =
        requests.length === 1
          ? {
              type: 'function_call',
              id: 'fc_' + randomUUID(),
              name: 'request_output',
              call_id: 'request_output',
              arguments: JSON.stringify({
                reason: 'direct_reply',
                content: { type: 'text', text: 'Project check complete.' },
              }),
            }
          : {
              type: 'message',
              id: 'msg_' + randomUUID(),
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'Done.', annotations: [] }],
            };
      sendSyntheticResponse(res, item, 'resp_' + randomUUID());
    });
    const voice = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    let service;
    t.after(async () => {
      finish.resolve();
      await service?.stop();
      for (const s of voice.clients) s.terminate();
      voice.close();
      model.closeAllConnections();
      model.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    });
    await once(voice, 'listening');
    await new Promise((ok) => model.listen(0, '127.0.0.1', ok));
    const originalFetch = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (String(url) === 'https://api.openai.com/v1/models')
        return Response.json({ data: [{ id: 'gpt-live-1.1' }] });
      return originalFetch(url, options);
    });
    const secureRequest = https.request;
    t.mock.method(https, 'request', function (opts, ...other) {
      if (opts.host !== 'api.openai.com' || opts.path !== '/v1/live/sessions')
        return secureRequest.call(this, opts, ...other);
      return http.request({
        host: '127.0.0.1',
        port: voice.address().port,
        path: opts.path,
        headers: opts.headers,
      });
    });
    const frames = [];
    let socket;
    const send = (event) => socket.send(JSON.stringify(event));
    function tool(id, name, args) {
      const delegation_id = 'd' + id,
        response_id = 'r' + id;
      send({ type: 'session.delegation.created', delegation: { id: delegation_id } });
      const nested = (event) => send({ type: 'response.event', delegation_id, event });
      nested({ type: 'response.created', response: { id: response_id } });
      nested({
        type: 'response.output_item.done',
        response_id,
        item: { type: 'function_call', call_id: id, name, arguments: JSON.stringify(args) },
      });
      nested({ type: 'response.completed', response: { id: response_id } });
      nested({ type: 'response.completed', response: { id: response_id } });
    }
    voice.on('connection', (s) => {
      socket = s;
      s.on('message', (raw) => {
        const event = JSON.parse(raw.toString());
        frames.push(event);
        if (event.type === 'session.start') send({ type: 'session.started' });
        if (event.type === 'session.close') send({ type: 'session.closed' });
      });
    });
    await writeFile(
      runtimeConfigPath,
      JSON.stringify({
        profiles: [
          {
            kind,
            profileId: kind,
            cwd: root,
            ...(kind === 'codex' ? { codexHome: root, model: 'chat-fixture' } : {}),
          },
        ],
      }),
    );
    service = await startRuntimeService(
      readConfig(
        {},
        {
          version: 1,
          logLevel: 'silent',
          storage: { dataRoot: root },
          gateway: { port: 0 },
          agent: { config: { workspaceRoot: join(root, 'workspaces') } },
          accounts: [{ tenantId: 'test', accountId: 'owner', token }],
          runtimeConfigPath,
          models: {
            providers: {
              local: {
                protocol: 'responses',
                model: 'chat-fixture',
                baseUrl: 'http://127.0.0.1:' + model.address().port + '/v1',
                apiKey: 'chat-key',
              },
            },
          },
        },
      ),
      kind === 'pi' ? { harnessInstallations: piInstallations } : {},
    );
    const gateway = createGatewayClient({ baseUrl: service.url, token });
    const chat = createChatClient({
      request: (path, method = 'GET', body) => gateway.request(method, path, body),
    });
    const { conversationId } = await chat.main(kind);
    await chat.selectRuntime(conversationId, {
      profileId: kind,
      model: { provider: 'hh-local', id: 'chat-fixture' },
      permission: 'ask',
    });
    const live = (path, body) => chat.pluginRequest('openai-live', 'POST', path, body);
    await live('/settings', {
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-live-1.1',
      enabled: true,
      apiKey: 'live-fixture',
      expectedRevision: null,
    });
    const id = randomUUID();
    let sequence = 0;
    const exchange = (progress) =>
      live('/live/exchange', {
        id,
        audio: 'AAAAAA==',
        sequence: sequence++,
        ...(progress && { progress }),
      });
    await live('/live/start', { id, locale: 'en' });
    assert.deepEqual(
      frames[0].session.delegation.responses.tools.map((t) => t.name),
      ['prepare_hh_task', 'get_hh_progress'],
    );
    send({ type: 'session.input_transcript.delta', delta: 'private-discussion' });
    tool('proposal', 'prepare_hh_task', { text: 'Check this project' });
    let proposal;
    await t.waitFor(
      async () => {
        proposal = (await exchange()).proposal;
        assert.ok(proposal);
      },
      { timeout: 4000 },
    );
    assert.equal(proposal, 'Check this project');
    assert.equal((await exchange()).proposal, undefined);
    assert.equal(requests.length, 0);
    assert.equal((await chat.get(conversationId)).messages.length, 0);
    const confirmed = 'Check this project, read only.';
    const key = randomUUID();
    const receipt = await chat.send(conversationId, confirmed, key, { response: 'receipt' });
    assert.equal(
      (await chat.send(conversationId, confirmed, key, { response: 'receipt' })).messageId,
      receipt.messageId,
    );
    let snapshot;
    await t.waitFor(
      async () => {
        snapshot = await chat.get(conversationId);
        assert.equal(snapshot.status, 'running');
        assert.equal(requests.length, 1);
      },
      { timeout: 22000, interval: 75 },
    );
    assert.equal(snapshot.turnMessageId, receipt.messageId);
    const runId = snapshot.runId;
    assert.ok(runId);
    assert.deepEqual(
      snapshot.messages.filter((m) => m.role === 'user').map((m) => m.text),
      [confirmed],
    );
    assert.ok(!JSON.stringify(requests).includes('private-discussion'));
    await exchange({ status: snapshot.status, toolCalls: 0 });
    await t.waitFor(() =>
      assert.ok(
        frames.some((e) => e.type === 'session.thinking.append' && e.content.includes('running')),
      ),
    );
    send({ type: 'session.input_transcript.delta', delta: 'How is it going?' });
    tool('progress', 'get_hh_progress', {});
    await t.waitFor(() =>
      assert.equal(frames.filter((e) => e.type === 'response.create').length, 2),
    );
    const outputs = frames
      .filter((e) => e.type === 'response.item.create')
      .map((e) => JSON.parse(e.item.output));
    assert.deepEqual(outputs, [
      { status: 'awaiting_user_confirmation', started: false },
      { status: 'running', toolCalls: 0 },
    ]);
    send({ type: 'session.output_transcript.delta', delta: 'Still working.' });
    const captions = [];
    await t.waitFor(async () => {
      captions.push(...(await exchange()).captions);
      assert.equal(captions.length, 2);
    });
    assert.deepEqual(
      captions.map((c) => c.role),
      ['user', 'assistant'],
    );
    assert.equal((await live('/live/end', { id })).confirmed, true);
    assert.equal((await chat.get(conversationId)).status, 'running');
    finish.resolve();
    await t.waitFor(
      async () => {
        snapshot = await chat.get(conversationId);
        assert.equal(snapshot.status, 'succeeded');
      },
      { timeout: 15000, interval: 80 },
    );
    assert.equal(snapshot.runId, runId);
    assert.equal(snapshot.messages.at(-1).text, 'Project check complete.');
    assert.equal(snapshot.runs.filter((run) => run.trigger.kind === 'human').length, 1);
    assert.equal(requests.length, 2);
    assert.ok(
      requests[1].input.some(
        (item) => item.type === 'function_call_output' && item.call_id === 'request_output',
      ),
    );
  },
);
