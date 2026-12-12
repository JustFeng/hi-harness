import test from 'node:test';
import assert from 'node:assert/strict';
import {
  connectHostToHub,
  createSecureHost,
  createSecureTransport,
  generateIdentity,
  pairDevice,
  formatHubPairingUri,
  parseHubPairingUri,
  createAutoChannel,
  ReplayWindow,
} from '../dist/index.js';

async function setup(now = Date.now) {
  const frames = [];
  const host = await createSecureHost({
    now,
    async dispatchRpc({ body, bodyBase64, raw }) {
      return raw ? { status: 200, headers: {}, bodyBase64 } : body;
    },
    openUpstreamSync({ cursor, onEvent }) {
      onEvent({ type: 'caught_up', cursor });
      return { close() {} };
    },
  });
  const channel = {
    kind: 'memory',
    async exchange(frame) {
      frames.push(frame);
      const { status, body } = await host.handleRpcEnvelope(frame);
      if (status !== 200) throw Object.assign(new Error(body.error), { status });
      return body;
    },
    openStream(handlers) {
      const stream = host.attachSyncStream({ send: handlers.onFrame, close: handlers.onClose });
      queueMicrotask(handlers.onOpen);
      return { send: stream.onFrame, close: stream.close };
    },
  };
  const invite = host.createPairInvite({ relayUrl: 'wss://relay.example', hostName: 'Laptop' });
  return {
    host,
    invite,
    frames,
    options: { ...invite, channel, deviceIdentity: await generateIdentity() },
  };
}
test('strict Hub URI, origin and expiry policy', async () => {
  const { invite } = await setup();
  const uri = formatHubPairingUri(invite);
  assert.deepEqual(parseHubPairingUri(uri), invite);
  for (const value of [uri + '&d=x', uri + '#x', uri.replace('v1', 'v2'), 'hhhub://v1?d=e30'])
    assert.throws(() => parseHubPairingUri(value));
  for (const update of [
    { v: 2 },
    { hostId: 'x' },
    { pairCode: '' },
    { hostName: '' },
    { hostSignPublic: 'bad' },
    { expiresAt: new Date(0).toISOString() },
    { token: 'secret' },
    ...[
      'http://example.org',
      'https://example.org/test',
      'https://user@test',
      'https://test?q',
      'ws://127.0.0.1',
      'file:///tmp',
    ].map((relayUrl) => ({ relayUrl })),
  ])
    assert.throws(() => formatHubPairingUri({ ...invite, ...update }));
  const dev = { allowInsecureLoopbackHttp: true };
  const local = formatHubPairingUri({ ...invite, relayUrl: 'http://127.0.0.1:8000' }, dev);
  assert.throws(() => parseHubPairingUri(local));
  assert.equal(parseHubPairingUri(local, dev).hostId, invite.hostId);
  assert.throws(() => formatHubPairingUri({ ...invite, relayUrl: 'http://external.example' }, dev));
});
test(
  'one-time pairing, signed handshake, replay, rekey, binary and sync revocation',
  { timeout: 5000 },
  async (t) => {
    const { options, host, frames } = await setup();
    await pairDevice(options);
    await assert.rejects(pairDevice(options), /expired_pair_code/);
    await assert.rejects(
      createSecureTransport({ ...options, hostSignPublic: (await generateIdentity()).signPublic }),
      /invalid_host_signature/,
    );
    const client = await createSecureTransport({
      ...options,
      channel: createAutoChannel([
        {
          kind: 'offline',
          exchange: async () => {
            throw new Error('offline');
          },
        },
        options.channel,
      ]),
    });
    t.after(() => client.close());
    assert.deepEqual(await client.chat.request('/v1/chat', 'POST', { text: 'message' }), {
      text: 'message',
    });
    const captured = frames.at(-1);
    assert.equal((await host.handleRpcEnvelope({ ...captured, seq: 1000 })).status, 400);
    assert.equal((await host.handleRpcEnvelope(captured)).body.error, 'replay_detected');
    assert.equal(
      (
        await client.requestRaw({
          path: '/v1/chat/attachments',
          method: 'POST',
          bodyBase64: 'AP8=',
        })
      ).bodyBase64,
      'AP8=',
    );
    const previous = client.sessionId;
    await client.rekey();
    assert.notEqual(client.sessionId, previous);
    const ready = Promise.withResolvers(),
      closed = Promise.withResolvers();
    client.sync('cursor', { message: ready.resolve, error: ready.reject, close: closed.resolve });
    assert.deepEqual(await ready.promise, { type: 'caught_up', cursor: 'cursor' });
    assert.equal(host.listDevices()[0].online, true);
    await host.revokeDevice(client.deviceId);
    await closed.promise;
    await assert.rejects(client.chat.request('/v1/me'), /untrusted_device/);
  },
);
test('expired codes and host failure blacklist', async () => {
  let now = Date.now();
  const { host, options } = await setup(() => now);
  now += 180000;
  await assert.rejects(pairDevice(options), /expired_pair_code/);
  for (let i = 0; i < 3; i++) await host.handleRpcEnvelope({ type: 'pair_req' }, 'ip');
  assert.equal((await host.handleRpcEnvelope({}, 'ip')).status, 429);
  assert.equal(host.blockedList().length, 1);
  now += 3600001;
  assert.equal(host.blockedList().length, 0);
  const window = new ReplayWindow(3);
  assert.deepEqual(
    [4, 2, 3, 2, 1, 0].map((seq) => window.accept(seq)),
    [true, true, true, false, false, false],
  );
});

test('connector handles connect timeout, bounded backoff, heartbeat and a sleep jump', (t) => {
  const sockets = [];
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  class FakeSocket {
    readyState = 0;
    pings = 0;
    constructor() {
      sockets.push(this);
    }
    open() {
      this.readyState = 1;
      this.onopen();
    }
    send(text) {
      if (JSON.parse(text).kind === 'ping') this.pings++;
    }
    close() {
      this.readyState = 3;
      this.onclose();
    }
  }
  const agent = connectHostToHub({
    relayUrl: 'https://relay.example',
    secureHost: { hostId: 'host' },
    WebSocketImpl: FakeSocket,
    reconnectDelayMs: 100,
    maxReconnectDelayMs: 150,
  });
  const tick = (ms) => {
    now += ms;
    t.mock.timers.tick(ms);
  };
  tick(10000);
  assert.equal(sockets[0].readyState, 3);
  tick(100);
  assert.equal(sockets.length, 2);
  tick(10000);
  tick(149);
  assert.equal(sockets.length, 2);
  tick(1);
  assert.equal(sockets.length, 3);
  const live = sockets[2];
  live.open();
  for (let i = 0; i < 3; i++) tick(5000);
  assert.equal(live.pings, 1);
  live.onmessage({ data: JSON.stringify({ kind: 'pong' }) });
  now += 60000;
  tick(5000);
  assert.equal(live.pings, 2);
  tick(3000);
  assert.equal(live.readyState, 3);
  agent.close();
  tick(30000);
  assert.equal(sockets.length, 3);
});
