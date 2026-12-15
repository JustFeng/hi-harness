import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import test from 'node:test';
import WebSocket from 'ws';
import {
  createChatClient,
  createDeviceClient,
  createGatewayClient,
  loginDevice,
  pairDevice,
  parsePairingUri,
  readChatInlineImage,
  splitChatInlineImages,
} from '@hi-harness/client-sdk';
import { localTls } from '../../apps/mobile/tests/connection-fixtures.mjs';
import { createDemoServer } from './mobile-demo-server/server.mjs';

test(
  'Direct demo uses the login language and does not return or retain submitted text',
  { timeout: 15000 },
  async (t) => {
    const accounts = {
      cn: { username: 'cn demo', password: 'cn-only' },
      en: { username: 'en demo', password: 'en-only' },
    };
    const server = createDemoServer({
      origin: 'https://127.0.0.1:17643',
      tls: localTls(t),
      accounts,
    });
    t.after(() => server.close());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseUrl = 'https://127.0.0.1:' + server.address().port;
    const phone = { deviceName: 'iPhone', platform: 'ios' };
    await assert.rejects(
      loginDevice(baseUrl, {
        ...phone,
        username: accounts.cn.username,
        password: accounts.en.password,
      }),
      { status: 401 },
    );
    assert.equal((await fetch(baseUrl + '/v1/auth/session')).status, 401);

    async function login(credentials) {
      const { token, agent, account } = await loginDevice(baseUrl, { ...phone, ...credentials });
      assert.equal(account.username, credentials.username);
      const agentId = agent.agentId;
      const gateway = createGatewayClient({ baseUrl, token, agentId });
      const transport = {
        request: (path, method = 'GET', body) => gateway.request(method, path, body),
      };
      const chat = createChatClient(transport);
      const device = createDeviceClient(transport);
      const { conversationId } = await gateway.main();
      assert.equal((await chat.mainConversation()).conversationId, conversationId);
      const initial = await chat.get(conversationId, 40, { paged: true });
      assert.deepEqual(
        initial.messages.map((m) => m.role),
        ['user', 'assistant'],
      );
      const { text, id } = initial.messages[1];
      const logo = splitChatInlineImages(text, { conversationId, messageId: id }).find(
        (part) => part.kind === 'image' && part.alt === 'hi harness',
      );
      assert.ok(logo?.path);
      const png = await readChatInlineImage(logo.path, async (path) => {
        const response = await fetch(baseUrl + path, {
          headers: { Authorization: 'Bearer ' + token, 'X-Agent-Id': agentId },
        });
        return {
          status: response.status,
          headers: Object.fromEntries(response.headers),
          bodyBase64: Buffer.from(await response.arrayBuffer()).toString('base64'),
        };
      });
      assert.equal(png.mimeType, 'image/png');
      assert.match(png.base64, /^iVBORw0KGgo/);
      return { token, agentId, account, device, chat, conversationId, initial, welcome: text };
    }

    const cn = await login(accounts.cn);
    assert.match(cn.welcome, /模拟数据/);
    assert.match(cn.welcome, /自行部署/);
    assert.match(cn.welcome, /不收集或记录聊天内容/);
    assert.match(cn.welcome, /24 小时/);
    const { token, agentId, conversationId, initial } = cn;
    const socket = new WebSocket(baseUrl.replace('https:', 'wss:') + '/v1/sync');
    t.after(() => socket.terminate());
    await once(socket, 'open');
    const frames = on(socket, 'message', { signal: t.signal });
    socket.send(
      JSON.stringify({ type: 'auth', mode: 'invalidate', token, agentId, cursor: initial.cursor }),
    );
    const ready = JSON.parse((await frames.next()).value[0]);
    assert.equal(ready.type, 'ready');
    assert.equal(ready.accountId, cn.account.accountId);
    assert.equal(ready.agentId, agentId);

    assert.equal(JSON.parse((await frames.next()).value[0]).type, 'caught_up');
    socket.send(JSON.stringify({ type: 'ping' }));
    assert.equal(JSON.parse((await frames.next()).value[0]).type, 'pong');

    async function send({ chat, conversationId, initial }, text, reply) {
      const sent = await chat.send(conversationId, text, 'first');
      assert.equal(sent.messages.length, initial.messages.length + 2);
      const [user, assistant] = sent.messages.slice(-2);
      assert.equal(user.clientMessageId, 'first');
      assert.ok(!JSON.stringify(sent).includes(text));
      assert.equal(assistant.role, 'assistant');
      assert.equal(assistant.text, reply);
      const retried = await chat.send(conversationId, text, 'first');
      assert.deepEqual(
        retried.messages.map((m) => m.id),
        sent.messages.map((m) => m.id),
      );
      assert.deepEqual(await chat.get(conversationId), initial);
    }
    await send(cn, 'private example in English', '收到。');

    const en = await login(accounts.en);
    assert.match(en.welcome, /mock data/i);
    assert.match(en.welcome, /your own AI/i);
    assert.match(en.welcome, /never stores or logs/);
    assert.match(en.welcome, /24 hours/);
    await assert.rejects(en.chat.get(conversationId), { status: 404 });
    await send(en, '请不要记录这段测试文字', 'OK.');
    const fresh = await login(accounts.cn);
    await assert.rejects(fresh.chat.get(conversationId), { status: 404 });
    const closed = once(socket, 'close');
    await cn.device.logout();
    await closed;
    await assert.rejects(cn.device.session(), { status: 401 });
    assert.equal((await en.device.session()).account.accountId, en.account.accountId);
  },
);

test('the demo page rotates language-specific QR codes without expiring active logins', async (t) => {
  const hour = 3600000;
  let now = Math.floor(Date.now() / hour) * hour;
  const server = createDemoServer({
    origin: 'https://demo.example.org/review/hi/',
    tls: localTls(t),
    accounts: {
      cn: { username: 'cn-review', password: 'sample-cn' },
      en: { username: 'en-review', password: 'sample-en' },
    },
    now: () => now,
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = 'https://127.0.0.1:' + server.address().port;
  async function ticket(query = '') {
    const res = await fetch(baseUrl + '/review/hi' + query);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const html = await res.text();
    const uri = html.match(/hhpair:\/\/v1\?d=[\w-]+/)?.[0];
    const ticket = parsePairingUri(uri);
    assert.deepEqual(ticket.endpoints, ['https://demo.example.org']);
    return ticket;
  }
  function pair({ pairingCode, runtimeId }) {
    return pairDevice(
      baseUrl,
      { pairingCode, deviceName: 'Demo', platform: 'ios' },
      { trustMode: 'ca', expectedRuntimeId: runtimeId },
    );
  }
  const en = await ticket();
  const cn = await ticket('?lang=cn');
  assert.notEqual(en.pairingCode, cn.pairingCode);
  const first = await pair(en);
  assert.equal(first.account.username, 'en-review');
  assert.equal(Date.parse(first.expiresAt) - Date.parse(first.device.createdAt), 24 * hour);
  assert.equal((await pair(cn)).account.username, 'cn-review');
  now += hour - 1;
  assert.equal((await ticket('?lang=en')).pairingCode, en.pairingCode);
  assert.notEqual((await pair(en)).token, first.token);
  now++;
  await assert.rejects(pair(en), { status: 401 });
  const next = await ticket();
  assert.notEqual(next.pairingCode, en.pairingCode);
  assert.equal((await pair(next)).account.username, 'en-review');
  const gateway = createGatewayClient({ baseUrl, token: first.token });
  assert.equal((await gateway.me()).accountId, first.account.accountId);
});
