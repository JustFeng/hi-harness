import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { startHubRelayServer } from '../dist/index.js';

const loopback = '127.0.0.1';
const udp = Buffer.from([17, 0, 0, 0]);
const connectionId = 'a'.repeat(24);
const auth = (token) => ({ authorization: 'Bearer ' + token });

function attribute(type, value) {
  const data = Buffer.from(value);
  const field = Buffer.alloc(4 + Math.ceil(data.length / 4) * 4);
  field.writeUInt16BE(type);
  field.writeUInt16BE(data.length, 2);
  data.copy(field, 4);
  return field;
}
function request(method, ...attributes) {
  const msg = Buffer.concat([randomBytes(20), ...attributes]);
  msg.writeUInt16BE(method);
  msg.writeUInt16BE(msg.length - 20, 2);
  msg.writeUInt32BE(0x2112a442, 4);
  return msg;
}
function valueOf(msg, type) {
  for (let i = 20; i < msg.length; ) {
    const len = msg.readUInt16BE(i + 2);
    if (msg.readUInt16BE(i) === type) return msg.subarray(i + 4, i + 4 + len);
    i += 4 + Math.ceil(len / 4) * 4;
  }
  assert.fail('Missing attribute ' + type);
}

async function peer(t, port) {
  const socket = createSocket('udp4');
  const received = [];
  socket.on('message', (b) => received.push(b));
  socket.bind(0, loopback);
  await once(socket, 'listening');
  t.after(() => socket.close());
  return {
    port: socket.address().port,
    send(packet) {
      socket.send(packet, port, loopback);
    },
    async receive(type) {
      await t.waitFor(() => assert.ok(received.some((p) => p.readUInt16BE() === type)));
      return received.find((p) => p.readUInt16BE() === type);
    },
    async noMapping() {
      await delay(70);
      assert.ok(received.every((b) => b.readUInt16BE() !== 0x101));
    },
    async proof(secret) {
      this.send(request(3, attribute(0x19, udp)));
      const challenge = await this.receive(0x113);
      assert.equal(valueOf(challenge, 9).readUInt16BE(2), 0x401);
      const realm = valueOf(challenge, 0x14);
      const password = createHmac('sha256', secret).update(connectionId).digest('base64url');
      const key = createHash('md5').update([connectionId, realm, password].join(':')).digest();
      const header = request(
        3,
        attribute(0x19, udp),
        attribute(6, connectionId),
        attribute(0x14, realm),
        attribute(0x15, valueOf(challenge, 0x15)),
      );
      header.writeUInt16BE(header.length + 4, 2);
      return Buffer.concat([header, attribute(8, createHmac('sha1', key).update(header).digest())]);
    },
  };
}

async function hub(t, options) {
  const relay = await startHubRelayServer({ host: loopback, port: 0, ...options });
  t.after(() => relay.close());
  const url =
    relay.url.replace('http:', 'ws:') +
    '/v1/relay/host?hostId=' +
    'c'.repeat(24) +
    '&pathVersion=1&stunVersion=1';
  const admin = async (suffix, body) => {
    const response = await fetch(relay.url + '/api/host-tokens' + suffix, {
      method: suffix ? 'PATCH' : 'POST',
      headers: auth(relay.adminToken),
      body: JSON.stringify(body),
    });
    assert.ok(response.ok);
    return response.json();
  };
  const { id, token } = await admin('', {});
  const ws = new WebSocket(url, { headers: auth(token) });
  const { stun } = JSON.parse((await once(ws, 'message'))[0]);
  const report = async (state) => {
    ws.send(
      JSON.stringify({
        kind: 'path_state',
        state,
        connectionId,
        deviceId: 'b'.repeat(24),
        stun: true,
      }),
    );
    const done = once(ws, 'message');
    ws.send(JSON.stringify({ kind: 'ping', ts: 1 }));
    await done;
  };
  return {
    relay,
    stun,
    report,
    token,
    disable: async () => {
      const closed = once(ws, 'close');
      await admin('/' + id, { disabled: true });
      await closed;
    },
  };
}

test('Hub discovery requires a live Host grant, a probing path and proof from the same UDP endpoint', async (t) => {
  const { relay, stun, report, token, disable } = await hub(t, {
    stun: { host: 'ice.example.org', port: 0 },
  });
  assert.equal(stun.host, 'ice.example.org');
  assert.equal(stun.port, relay.stunPort);
  assert.ok(!JSON.stringify(stun).includes(token));
  const a = await peer(t, stun.port),
    b = await peer(t, stun.port);
  a.send(request(1));
  await a.noMapping();
  await report('probing');
  const query = request(1);
  a.send(query);
  b.send(request(1));
  const proof = await a.proof(stun.secret);
  const invalid = Buffer.from(proof);
  invalid[invalid.length - 1] ^= 1;
  a.send(invalid);
  b.send(proof);
  await Promise.all([a.noMapping(), b.noMapping()]);
  a.send(proof);
  const reply = await a.receive(0x101);
  assert.deepEqual(reply.subarray(8, 20), query.subarray(8, 20));
  const mapped = valueOf(reply, 0x20);
  assert.equal(mapped.readUInt16BE(2) ^ 0x2112, a.port);
  assert.equal(mapped.readUInt32BE(4) ^ 0x2112a442, 0x7f000001);
  await b.noMapping();
  assert.equal(relay.stats().stun.bindings, 1);
  assert.ok(!JSON.stringify(relay.stats()).includes(stun.secret));
  const c = await peer(t, stun.port);
  c.send(request(1));
  const late = await c.proof(stun.secret);
  await disable();
  c.send(late);
  await c.noMapping();
});

test('leaving probing or exceeding the grant lifetime invalidates discovery', async (t) => {
  for (const state of ['udp', 'closed', 'expired']) {
    const { stun, report } = await hub(t);
    await report('probing');
    const a = await peer(t, stun.port);
    const proof = await a.proof(stun.secret);
    if (state === 'expired') {
      const future = Date.now() + 15000;
      t.mock.method(Date, 'now', () => future);
    } else await report(state);
    a.send(proof);
    a.send(request(1));
    await a.noMapping();
  }
});

test('forced relay and an occupied UDP port leave the Hub available without discovery', async (t) => {
  const forced = await hub(t, { forceRelay: true });
  assert.equal(forced.stun, undefined);
  assert.equal(forced.relay.stunPort, undefined);
  const occupied = await peer(t, 9);
  const { relay, stun } = await hub(t, { stun: { port: occupied.port } });
  assert.equal(stun, undefined);
  assert.equal(relay.stats().summary.onlineHosts, 1);
  assert.equal((await fetch(relay.url + '/healthz')).status, 200);
});

test('a verified probe can arrive before Binding and cannot authorize unrelated transactions', async (t) => {
  const { stun, relay, report } = await hub(t);
  await report('probing');
  const a = await peer(t, stun.port);
  const signed = await a.proof(stun.secret);
  a.send(signed);
  const packet = request(1);
  a.send(packet);
  assert.deepEqual((await a.receive(0x101)).subarray(8, 20), packet.subarray(8, 20));
  a.send(request(1));
  await delay(60);
  assert.equal(relay.stats().stun.bindings, 1);
  await report('fallback');
  a.send(packet);
  await delay(60);
  assert.equal(relay.stats().stun.bindings, 1);
});

test('STUN configuration is validated before startup and the UDP listener closes with its Hub', async (t) => {
  for (const stun of [
    { host: 'user@host' },
    { host: 'bad host' },
    { host: 'x:4000' },
    { port: 65536 },
    { port: -1 },
    { bind: 'bad' },
  ])
    await assert.rejects(startHubRelayServer({ host: loopback, port: 0, stun }), /Invalid STUN/);
  const first = await startHubRelayServer({ host: loopback, port: 0 });
  const port = first.stunPort;
  await first.close();
  const second = await startHubRelayServer({ host: loopback, port: 0, stun: { port } });
  t.after(() => second.close());
  assert.equal(second.stunPort, port);
});
