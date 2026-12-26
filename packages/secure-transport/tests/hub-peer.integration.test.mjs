import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { startHubRelayServer } from '../../../apps/hub/dist/index.js';
import { createTestHost } from '../../../tests/support/transport-fixture.mjs';
import {
  connectHostToHub,
  createHubRelayChannel,
  createSecureTransport,
  generateIdentity,
  pairDevice,
} from '../dist/index.js';

// Only the ICE layer is simulated. Signaling, grants, RPC and sync use the real Hub and transport.
function peers(protocol) {
  const ends = [];
  let label;
  async function createHubPeer() {
    const index = ends.length;
    const dc = {
      readyState: 'connecting',
      bufferedAmount: 0,
      send(data) {
        const other = ends[1 - index].dc;
        queueMicrotask(() => other.onmessage?.({ data }));
      },
    };
    const peer = {
      dc,
      iceGatheringState: 'complete',
      createDataChannel(name) {
        label = dc.label = name;
        return dc;
      },
      createOffer() {
        return { type: 'offer', sdp: 'm=application test-offer' };
      },
      createAnswer() {
        return { type: 'answer', sdp: 'm=application test-answer' };
      },
      setLocalDescription(desc) {
        this.localDescription = desc;
      },
      async setRemoteDescription({ type }) {
        if (type === 'offer') return;
        const host = ends[1];
        host.dc.label = label;
        host.ondatachannel({ channel: host.dc });
        for (const { dc } of ends) {
          dc.readyState = 'open';
          dc.onopen();
        }
      },
      async getStats() {
        return [
          {
            type: 'candidate-pair',
            state: 'succeeded',
            nominated: true,
            localCandidateId: 'local',
          },
          { id: 'local', protocol },
        ];
      },
      close() {
        dc.readyState = 'closed';
        dc.onclose?.();
      },
    };
    ends.push(peer);
    return peer;
  }
  return { createHubPeer, ends };
}
async function setup(t, { force, legacy, protocol = 'udp', factory } = {}) {
  const frames = [];
  const { createHubPeer, ends } = peers(protocol);
  const peer = { createHubPeer: factory ?? createHubPeer };
  const relay = await startHubRelayServer({
    host: '127.0.0.1',
    port: 0,
    forceRelay: force === 'hub',
    onWireFrame: (_, text) => frames.push(text),
  });
  const stats = async () =>
    (
      await fetch(relay.url + '/api/stats', {
        headers: { authorization: 'Bearer ' + relay.adminToken },
      })
    ).json();
  let writes = 0;
  const host = await createTestHost({
    async dispatchRpc({ body, method, path }) {
      if (method === 'POST') writes++;
      if (path === '/v1/lost') ends[0].close();
      return body ?? 'ok';
    },
    openUpstreamSync({ onEvent, cursor }) {
      onEvent({ type: 'caught_up', cursor: cursor ?? 'position' });
      return { close() {} };
    },
  });
  const connected = Promise.withResolvers();
  const base = { relayUrl: relay.url, allowInsecureLoopbackHttp: true };
  const agent = connectHostToHub({
    ...base,
    secureHost: host,
    relayAuthToken: relay.hostToken,
    ...(legacy === 'host' ? {} : peer),
    forceHubRelay: force === 'host',
    WebSocketImpl:
      legacy === 'hub'
        ? class extends WebSocket {
            constructor(url, opts) {
              const address = new URL(url);
              address.searchParams.delete('pathVersion');
              super(address, opts);
            }
          }
        : WebSocket,
    onState(value) {
      if (value === 'connected') connected.resolve();
    },
  });
  let client;
  t.after(async () => {
    client?.close();
    agent.close();
    host.closeAll();
    await relay.close();
  });
  await connected.promise;
  const deviceIdentity = await generateIdentity();
  const invite = host.createPairInvite(base);
  const channel = createHubRelayChannel({
    ...base,
    hostId: host.hostId,
    deviceId: deviceIdentity.id,
  });
  const options = { ...invite, channel, deviceIdentity };
  await pairDevice(options);
  client = await createSecureTransport({
    ...options,
    ...(legacy === 'client' ? {} : { hubPeer: { ...peer, forceHubRelay: force === 'client' } }),
  });
  return { client, frames, stats, ends, host, writes: () => writes };
}

for (const side of ['hub', 'host', 'client']) {
  test('legacy ' + side + ' keeps ordinary Hub RPC without attempting ICE', async (t) => {
    const { client, stats, ends } = await setup(t, { legacy: side });
    assert.equal(await client.chat.request('/v1/read'), 'ok');
    assert.deepEqual(ends, []);
    const result = await stats();
    assert.deepEqual(result.paths, []);
    assert.equal(result.summary.activeStreams, 0);
  });
  test('force relay at ' + side + ' prevents ICE on both endpoints', async (t) => {
    const { client, stats, ends } = await setup(t, { force: side });
    assert.equal(await client.chat.request('/v1/read'), 'ok');
    assert.deepEqual(ends, []);
    assert.equal((await stats()).summary.pathCounts.forced, 1);
  });
}

test(
  'encrypted signaling, fragmented RPC and sync over UDP recover after a lost write response',
  { timeout: 10000 },
  async (t) => {
    const { client, stats, frames, writes } = await setup(t);
    const before = await stats();
    assert.equal(before.summary.pathCounts.udp, 1);
    const bytes = randomBytes(1100000).toString('base64');
    const [echo, value] = await Promise.all([
      client.chat.request('/v1/send', 'POST', { bytes }),
      client.chat.request('/v1/read'),
    ]);
    assert.ok(echo.bytes === bytes);
    assert.equal(value, 'ok');
    const ready = Promise.withResolvers(),
      closed = Promise.withResolvers();
    client.sync(undefined, { message: ready.resolve, error: ready.reject, close: closed.resolve });
    assert.equal((await ready.promise).cursor, 'position');
    assert.equal((await stats()).summary.bytesRelayed, before.summary.bytesRelayed);
    await assert.rejects(client.chat.request('/v1/lost', 'POST', { text: 'private' }), /peer_lost/);
    await closed.promise;
    assert.equal(await client.chat.request('/v1/read'), 'ok');
    assert.equal(writes(), 2);
    const after = await stats();
    assert.equal(after.summary.pathCounts.fallback, 1);
    assert.equal(after.summary.rpcCount, before.summary.rpcCount + 1);
    assert(!frames.some((f) => /test-offer|test-answer|\/v1\/send|\/v1\/read/.test(f)));
  },
);

test('TCP path retries a lost GET once on the relay', async (t) => {
  const { client, stats } = await setup(t, { protocol: 'tcp' });
  assert.equal((await stats()).summary.pathCounts.tcp, 1);
  assert.equal(await client.chat.request('/v1/lost'), 'ok');
  assert.equal(client.channelKind, 'hub_relay');
});

test('a closing data channel sends the next write over the relay exactly once', async (t) => {
  const { client, ends, stats, writes } = await setup(t);
  const before = await stats();
  // A native data channel can start closing before it dispatches the close event.
  ends[0].dc.readyState = 'closing';
  ends[0].dc.send = () => {
    throw new Error('channel closing');
  };
  assert.equal(await client.chat.request('/v1/send', 'POST'), 'ok');
  assert.equal(writes(), 1);
  assert.equal(client.channelKind, 'hub_relay');
  assert.equal((await stats()).summary.rpcCount, before.summary.rpcCount + 1);
});

for (const partial of [false, true]) {
  test(`cancelling a ${partial ? 'partially sent' : 'queued'} write prevents later delivery`, async (t) => {
    const { client, ends, writes } = await setup(t);
    const dc = ends[0].dc;
    const blocked = Promise.withResolvers();
    let sent = false;
    const send = dc.send.bind(dc);
    dc.send = (data) => {
      sent = true;
      send(data);
    };
    Object.defineProperty(dc, 'bufferedAmount', {
      configurable: true,
      get() {
        if (partial && !sent) return 0;
        blocked.resolve();
        return 1024 * 1024;
      },
    });
    const controller = new AbortController();
    const write = client.requestRaw(
      { method: 'POST', path: '/v1/send', bodyText: 'x'.repeat(32 * 1024) },
      controller.signal,
    );
    await blocked.promise;
    assert.equal(sent, partial);
    controller.abort();
    await assert.rejects(write, /aborted/i);
    Object.defineProperty(dc, 'bufferedAmount', { value: 0 });
    assert.equal(await client.chat.request('/v1/read'), 'ok');
    assert.equal(writes(), 0);
    assert.equal(client.channelKind, partial ? 'hub_relay' : 'hub_peer');
  });
}

test('revocation closes the peer along with its Hub control stream', async (t) => {
  const { client, host, ends } = await setup(t);
  assert.equal(client.channelKind, 'hub_peer');
  await host.revokeDevice(client.deviceId);
  assert.equal(ends[1].dc.readyState, 'closed');
  await t.waitFor(() => assert.equal(client.channelKind, 'hub_relay'));
  await assert.rejects(client.chat.request('/v1/read'), /untrusted_device/);
});

test(
  'late peer initialization after the negotiation deadline is discarded',
  { timeout: 9000 },
  async (t) => {
    const factory = Promise.withResolvers();
    const { client, stats } = await setup(t, { factory: () => factory.promise });
    assert.equal(await client.chat.request('/v1/read'), 'ok');
    const closed = Promise.withResolvers();
    factory.resolve({ close: closed.resolve });
    await closed.promise;
    await t.waitFor(async () => assert.equal((await stats()).summary.pathCounts.fallback, 1));
  },
);
