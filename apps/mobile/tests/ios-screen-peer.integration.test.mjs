import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createTestPeerPair } from '../../../tests/support/transport-fixture.mjs';
import { sharingFixture } from './ios-executor-fixture.mjs';
import { iosLoopback } from './ios-executor-loopback.mjs';

const directory = process.env.HH_IOS_VIDEO_DIR;
const jpeg = process.env.HH_IOS_CUA_FRAME
  ? await readFile(process.env.HH_IOS_CUA_FRAME)
  : randomBytes(308045);
const timeout = { timeout: 15000 };

async function until(predicate, description) {
  for (let i = 0; i < 500 && !predicate(); i++) await sleep(5);
  assert.ok(predicate(), description);
}

// Delay only the client factory. Both the simulated and native transports exercise
// the same encrypted path stream, WebSocket relay, executor bridge and Gateway.
function connection() {
  const factory = Promise.withResolvers();
  const probing = Promise.withResolvers();
  const upgraded = Promise.withResolvers();
  const dropped = Promise.withResolvers();
  const paths = [];
  const peers = [];
  const packets = [];
  let resets = 0;
  let rpcs = 0;
  const candidates = [0, 0];
  const mock = createTestPeerPair('udp');
  let dc;
  let hold = false;
  let onPacket;
  const peer = {
    async createHubPeer(iceServers) {
      probing.resolve();
      await factory.promise;
      const pc = directory
        ? new (createRequire(new URL('../../runtime-service/package.json', import.meta.url))(
            '@roamhq/wrtc',
          ).RTCPeerConnection)({ iceServers })
        : await mock.createHubPeer(iceServers);
      const index = peers.length;
      peers.push(pc);
      if (directory) {
        const add = pc.addIceCandidate.bind(pc);
        pc.addIceCandidate = async (candidate) => {
          const result = await add(candidate);
          if (candidate.candidate) candidates[index]++;
          return result;
        };
      }
      if (!index) {
        const create = pc.createDataChannel.bind(pc);
        pc.createDataChannel = (name, options) => {
          assert.equal(name, 'hh-hub-v1');
          dc = create(name, options);
          const forward = dc.send.bind(dc);
          // Force a deterministic partial send without changing the SCTP connection.
          const buffered = Object.getOwnPropertyDescriptor(
            Object.getPrototypeOf(dc),
            'bufferedAmount',
          )?.get;
          Object.defineProperty(dc, 'bufferedAmount', {
            configurable: true,
            get: () => (hold ? 600000 : (buffered?.call(dc) ?? 0)),
          });
          dc.send = (data) => {
            if (data === '!') resets++;
            if (
              typeof data === 'string' &&
              data[0] === '.' &&
              JSON.parse(data.slice(1)).type === 'rpc'
            )
              rpcs++;
            if (data instanceof ArrayBuffer) {
              packets.push(Buffer.from(data));
              if (onPacket?.(data) === false) return;
            }
            forward(data);
          };
          return dc;
        };
      }
      return pc;
    },
    onHubPathChange(value) {
      paths.push(value);
      if (value === 'p2p') upgraded.resolve();
      if (value === 'fallback') dropped.resolve();
    },
  };
  return {
    peer,
    paths,
    packets,
    candidates,
    probing: probing.promise,
    peers,
    dropped: dropped.promise,
    async upgrade() {
      factory.resolve();
      await upgraded.promise;
      assert.equal(peers.length, 2);
      assert.equal(dc.readyState, 'open');
    },
    get resets() {
      return resets;
    },
    get rpcs() {
      return rpcs;
    },
    get channel() {
      return dc;
    },
    intercept(callback) {
      onPacket = callback;
    },
    pause(value) {
      hold = value;
    },
  };
}

function checkBinary(packets) {
  assert.ok(packets.length > 0);
  for (const packet of packets) {
    assert.equal(packet.toString('ascii', 0, 4), 'HHF1');
    assert.ok(packet.length <= 16384);
  }
}

for (const codec of ['h264', 'hevc']) {
  test('iOS HHF1 relay, upgrade, cancellation and drop with ' + codec, timeout, async (t) => {
    const units = await Promise.all(
      [0, 1, 2, 3].map((index) =>
        directory
          ? readFile(join(directory, codec + '-' + index + '.bin'))
          : randomBytes([112000, 24000, 7500, 151000][index]),
      ),
    );
    const delivered = [];
    const link = connection();
    const hub = [];
    const native = sharingFixture(jpeg);
    native.frame.data = new Uint8Array(jpeg);
    let next;
    const requests = [];
    native.captureVideoPreview = async (_, __, requested, force) => {
      if (next === undefined) return { retryAfterMs: 5 };
      const i = next;
      next = undefined;
      requests.push([requested, force]);
      const frame = await native.capturePreview();
      return {
        ...frame,
        width: 720,
        height: 1278,
        unchanged: false,
        video: { codec, keyFrame: i === 0 || i === 3, ptsUs: i * 200000 },
        data: new Uint8Array(units[i]),
      };
    };
    const { send, request } = await iosLoopback(t, 'hub', native, {
      dispatchRpc: async ({ path }) => path,
      peer: link.peer,
      onWireFrame(kind, data) {
        if (kind === 'c2h_binary') hub.push(data);
      },
    });
    native.change('running');
    native.connectHardware();
    await link.probing;
    assert.equal((await send('preview', { codec })).error, 'preview_unavailable');
    const commands = [];
    async function control() {
      const x = 10 + commands.length;
      commands.push(Math.round((x / native.frame.width) * 10000));
      const [status, tap] = await Promise.all([send('status'), send('tap', { x, y: 11 })]);
      assert.equal(status.status, 'running');
      assert.equal(tap.performed, true);
    }
    async function picture() {
      const [result] = await Promise.all([send('screenshot'), control()]);
      assert.deepEqual(Buffer.from(result.image.data, 'base64'), jpeg);
    }
    async function video(index) {
      next = index;
      if (!index) await native.setPreview(true, 'speed', 720, 'balanced', 200, false, 'color');
      await control();
      await until(() => native.feedback.length > index, 'missing preview ACK ' + index);
      assert.equal(native.feedback[index].accepted, true);
      const result = await send('preview', { afterSeq: index, codec });
      assert.ok(result.video, JSON.stringify({ error: result.error, frameSeq: result.frameSeq }));
      const { data, ...meta } = result.video;
      assert.deepEqual(meta, {
        codec,
        keyFrame: index === 0 || index === 3,
        ptsUs: index * 200000,
      });
      const bytes = Buffer.from(data, 'base64');
      assert.deepEqual(bytes, units[index]);
      delivered.push(bytes);
    }
    const [first, status] = await Promise.all([send('observe'), send('status')]);
    assert.equal(status.status, 'running');
    assert.deepEqual(Buffer.from(first.image.data, 'base64'), jpeg);
    checkBinary(hub);
    const firstJpeg = hub.splice(0).length;
    await video(0);
    checkBinary(hub);
    const firstVideo = hub.splice(0).length;
    assert.deepEqual(link.paths, ['probing']);
    await Promise.all([link.upgrade(), control()]);
    const dc = link.channel;
    await picture();
    checkBinary(link.packets);
    const peerJpeg = link.packets.splice(0).length;
    await video(1);
    checkBinary(link.packets);
    const peerVideo = link.packets.splice(0).length;
    assert.equal(hub.length, 0);
    if (directory)
      assert.ok(
        link.candidates.some((n) => n > 0),
        'trickle ICE was applied',
      );
    const firstPart = Promise.withResolvers();
    link.intercept(() => {
      link.pause(true);
      firstPart.resolve();
    });
    const abort = new AbortController();
    const cancelled = assert.rejects(send('screenshot', {}, abort.signal), /unknown/);
    await firstPart.promise;
    await control();
    abort.abort();
    await cancelled;
    await until(() => link.resets === 1, 'missing ordered ! reset');
    assert.equal(link.packets.length, 1);
    link.intercept();
    link.pause(false);
    const [rpc] = await Promise.all([request('/v1/read'), picture(), video(2)]);
    assert.equal(rpc, '/v1/read');
    assert.equal(link.rpcs, 1);
    assert.equal(link.channel, dc);
    assert.equal(dc.readyState, 'open');
    assert.equal(hub.length, 0);
    // A new viewer cannot decode a P frame. Request a fresh IDR on the same connection.
    assert.equal((await send('preview', { codec })).error, 'preview_unavailable');
    await control();
    const partial = Promise.withResolvers();
    link.intercept(() => {
      link.pause(true);
      partial.resolve();
    });
    const pending = video(3);
    await partial.promise;
    await control();
    const last = link.packets.at(-1);
    const inFlight = Promise.withResolvers();
    const release = Promise.withResolvers();
    const perform = native.hardwareCommand;
    native.hardwareCommand = async (...args) => {
      inFlight.resolve();
      await release.promise;
      return perform(...args);
    };
    const crossing = control();
    await inFlight.promise;
    link.peers[0].close();
    await link.dropped;
    release.resolve();
    await Promise.all([crossing, pending]);
    checkBinary(hub);
    assert.deepEqual(hub[0], last, 'fallback reuses identical unacknowledged ciphertext');
    const fallbackVideo = hub.splice(0).length;
    await picture();
    checkBinary(hub);
    assert.deepEqual(
      native.commands.map(({ command }) => command.x),
      commands,
    );
    assert.deepEqual(requests, [
      [codec, true],
      [codec, false],
      [codec, false],
      [codec, true],
    ]);
    assert.equal(link.peers.length, 2);
    t.diagnostic(
      JSON.stringify({
        codec,
        paths: link.paths,
        candidates: link.candidates,
        firstJpeg,
        firstVideo,
        peerJpeg,
        peerVideo,
        resets: link.resets,
        fallbackVideo,
        fallbackJpeg: hub.length,
        taps: commands.length,
        status: commands.length + 1,
      }),
    );
    if (directory) await writeFile(join(directory, 'received.' + codec), Buffer.concat(delivered));
  });
}

for (const failure of ['send error', 'silent drop']) {
  test('iOS HHF1 ' + failure + ' falls back once without losing control', timeout, async (t) => {
    const link = connection();
    const native = sharingFixture(jpeg);
    const hub = [];
    const { send } = await iosLoopback(t, 'hub', native, {
      peer: link.peer,
      onWireFrame(kind, data) {
        if (kind === 'c2h_binary') hub.push(data);
      },
    });
    native.change('running');
    native.connectHardware();
    await link.upgrade();
    assert.equal((await send('observe')).ok, true);
    assert.equal(hub.length, 0);
    const first = Promise.withResolvers();
    link.intercept(() => {
      first.resolve();
      if (failure === 'send error') throw Error('send failure');
      return false;
    });
    const pending = send('screenshot');
    await first.promise;
    const tap = () => send('tap', { x: 1, y: 2 });
    assert.equal((await tap()).performed, true);
    assert.deepEqual(Buffer.from((await pending).image.data, 'base64'), jpeg);
    assert.equal((await tap()).performed, true);
    assert.equal(native.commands.length, 2);
    assert.equal(link.paths.filter((p) => p === 'fallback').length, 1);
    checkBinary(hub);
  });
}

test(
  'ending a partially sent video resets only that preview and permits the next JPEG',
  timeout,
  async (t) => {
    const native = sharingFixture(jpeg);
    const link = connection();
    const hub = [];
    const first = Promise.withResolvers();
    native.captureVideoPreview = async () => ({
      ...(await native.capturePreview()),
      video: { codec: 'hevc', keyFrame: true, ptsUs: 0 },
      data: new Uint8Array(
        directory ? await readFile(join(directory, 'hevc-0.bin')) : randomBytes(95000),
      ),
    });
    const { send } = await iosLoopback(t, 'hub', native, {
      peer: link.peer,
      onWireFrame(kind, data) {
        if (kind === 'c2h_binary') hub.push(data);
      },
    });
    native.change('running');
    await link.upgrade();
    const channel = link.channel;
    await send('preview', { codec: 'h265' });
    await send('status');
    link.intercept(() => {
      link.pause(true);
      first.resolve();
    });
    await native.setPreview(true, 'quality', 720, 'high', 200, false, 'color');
    await first.promise;
    await native.setPreview(false);
    await until(() => link.resets === 1, 'missing preview cancellation');
    link.intercept();
    link.pause(false);
    assert.equal((await send('preview')).error, 'preview_unavailable');
    await send('status');
    await native.setPreview(true, 'speed', 720, 'balanced', 1000, false, 'color');
    await until(() => native.feedback.length === 1, 'JPEG following video cancellation');
    assert.deepEqual(Buffer.from((await send('preview')).image.data, 'base64'), jpeg);
    assert.equal(channel.readyState, 'open');
    assert.equal(hub.length, 0);
  },
);
