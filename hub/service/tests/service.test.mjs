import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import WebSocket from 'ws';
import { startHubRelayServer } from '../server.mjs';

const hostId = 'a'.repeat(24);
const deviceId = 'b'.repeat(24);
const auth = (token) => ({ authorization: 'Bearer ' + token });

async function setup(t) {
  const server = await startHubRelayServer({ host: '127.0.0.1', port: 0 });
  t.after(() => server.close());
  return {
    ...server,
    hostUrl: server.url.replace('http:', 'ws:') + '/v1/relay/host?hostId=' + hostId,
  };
}

test('health, token-free admin shell and static web preflight', async (t) => {
  const { url, adminUrl, adminToken, hostToken } = await setup(t);
  assert.equal((await (await fetch(url + '/healthz')).json()).ok, true);
  assert.equal(adminUrl, url + '/admin');
  const admin = await fetch(adminUrl);
  assert.equal(admin.status, 200);
  const html = await admin.text();
  assert.match(html, /\/api\/stats/);
  for (const token of [adminToken, hostToken, 'localStorage']) assert.ok(!html.includes(token));
  const preflight = await fetch(url + '/v1/relay/rpc', {
    method: 'OPTIONS',
    headers: {
      origin: 'https://web.example',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.match(preflight.headers.get('access-control-allow-headers'), /content-type/i);
  assert.match(preflight.headers.get('access-control-allow-methods'), /POST/);
  await assert.rejects(
    startHubRelayServer({ port: 0, hostToken: 'same', adminToken: 'same' }),
    /distinct/,
  );
});

test(
  'roles are isolated and opaque HTTP and WebSocket traffic reaches its host',
  { timeout: 15000 },
  async (t) => {
    const { url, hostUrl, hostToken, adminToken } = await setup(t);
    const stats = url + '/api/stats';
    const kick = url + '/api/hosts/' + hostId + '/disconnect';
    for (const headers of [{}, auth(adminToken)]) {
      const ws = new WebSocket(hostUrl, { headers });
      const [, response] = await once(ws, 'unexpected-response');
      assert.equal(response.statusCode, 401);
      response.resume();
    }
    assert.equal((await fetch(stats)).status, 401);
    assert.equal((await fetch(stats, { headers: auth(hostToken) })).status, 401);
    assert.equal((await fetch(kick, { method: 'POST', headers: auth(hostToken) })).status, 401);

    const host = new WebSocket(hostUrl, { headers: auth(hostToken) });
    await once(host, 'open');
    const envelope = { v: 1, type: 'rpc_req', ciphertext: 'a'.repeat(2 * 1024 * 1024) };
    const pending = once(host, 'message');
    const response = fetch(url + '/v1/relay/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetHostId: hostId, deviceId, envelope }),
    });
    const packet = JSON.parse((await pending)[0]);
    assert.equal(packet.kind, 'rpc_req');
    assert.deepEqual(packet.envelope, envelope);
    host.send(JSON.stringify({ kind: 'rpc_res', reqId: packet.reqId, status: 200, envelope }));
    const res = await response;
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(await res.json(), { envelope });

    const opened = once(host, 'message');
    const stream = new WebSocket(
      url.replace('http:', 'ws:') + '/v1/relay/stream?hostId=' + hostId + '&deviceId=' + deviceId,
    );
    await once(stream, 'open');
    const { streamId } = JSON.parse((await opened)[0]);
    const frame = { envelope: { type: 'sync_frame', ciphertext: 'opaque' } };
    const received = once(host, 'message');
    stream.send(JSON.stringify(frame));
    const forwarded = JSON.parse((await received)[0]);
    assert.deepEqual(forwarded, { kind: 'stream_frame', streamId, ...frame });
    const inbound = once(stream, 'message');
    host.send(JSON.stringify(forwarded));
    assert.deepEqual(JSON.parse((await inbound)[0]), frame);
    const metadata = await (await fetch(stats, { headers: auth(adminToken) })).json();
    assert.equal(metadata.summary.activeStreams, 1);
    assert.equal(metadata.summary.rpcCount, 1);
    for (const value of [hostToken, adminToken, 'ciphertext', 'opaque'])
      assert.ok(!JSON.stringify(metadata).includes(value));
    const closed = Promise.all([once(host, 'close'), once(stream, 'close')]);
    assert.equal(
      (await (await fetch(kick, { method: 'POST', headers: auth(adminToken) })).json())
        .disconnected,
      true,
    );
    await closed;
  },
);
