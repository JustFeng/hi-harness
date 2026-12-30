import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { sharingFixture } from './ios-executor-fixture.mjs';
import { iosLoopback } from './ios-executor-loopback.mjs';

const jpeg = process.env.HH_IOS_CUA_FRAME
  ? await readFile(process.env.HH_IOS_CUA_FRAME)
  : randomBytes(308045);
const timeout = { timeout: 15000 };

async function setup(t, options = {}) {
  const native = sharingFixture(jpeg);
  // Expo maps Swift Data to Uint8Array. Legacy peers must still get normal Base64.
  native.frame.data = new Uint8Array(jpeg);
  const sample = native.capturePreview;
  native.capturePreview = async () => {
    const frame = await sample();
    if (frame.data) frame.data = new Uint8Array(jpeg);
    return frame;
  };
  const uploads = [];
  const { send, wire } = await iosLoopback(t, 'hub', native, {
    ...options,
    onWireFrame(kind, data) {
      if (kind === 'c2h_stream' || kind === 'c2h_binary') uploads.push(data);
    },
  });
  native.change('running');
  await send('status');
  uploads.length = 0;
  return { send, native, uploads, wire };
}
const binary = (uploads) => uploads.filter(Buffer.isBuffer);
function exact(frame) {
  assert.equal(frame.ok, true);
  assert.equal(frame.image.mimeType, 'image/jpeg');
  assert.deepEqual(Buffer.from(frame.image.data, 'base64'), jpeg);
}
const tap = (send) => send('tap', { x: 40, y: 50 });

test(
  'same JPEG over legacy and HHF1 Hub paths: exact bytes and measured wire costs',
  timeout,
  async (t) => {
    const sizes = [];
    for (const legacy of [true, false]) {
      await t.test(legacy ? 'download-only Hub' : 'bidirectional Hub', async (t) => {
        const { send, native, uploads } = await setup(t, {
          intercept(options, attach) {
            assert.equal(options.binaryScreen, true);
            return attach({ ...options, binaryScreen: !legacy });
          },
        });
        const start = performance.now();
        exact(await send('screenshot'));
        const time = performance.now() - start;
        const size = uploads.reduce((n, p) => n + Buffer.byteLength(p), 0);
        const packets = binary(uploads);
        sizes.push(size);
        t.diagnostic(
          JSON.stringify({
            legacy,
            jpeg: jpeg.length,
            frames: uploads.length,
            bytes: size,
            ms: time.toFixed(2),
          }),
        );
        if (legacy) {
          assert.equal(packets.length, 0);
          assert.ok(size > jpeg.toString('base64').length);
        } else {
          assert.equal(packets.length, uploads.length);
          assert.ok(packets.length > 0);
          let offset = 0;
          for (const packet of packets) {
            assert.equal(packet.toString('ascii', 0, 4), 'HHF1');
            assert.equal(Number(packet.readBigUInt64BE(4)), offset);
            assert.ok(packet.length <= 16384);
            offset += packet.length - 28;
          }
          assert.ok(offset > jpeg.length && offset < jpeg.length + 1024);
        }
        uploads.length = 0;
        await native.setPreview(true, 'quality', 720, 'high', 1000, false, 'color');
        for (let i = 0; i < 200 && !native.feedback.length; i++) await sleep(10);
        assert.equal(native.feedback[0]?.accepted, true);
        exact(await send('preview'));
        assert.equal(binary(uploads).length > 0, !legacy);
      });
    }
    const encoded = Buffer.byteLength(jpeg.toString('base64'));
    const [legacy, current] = sizes;
    t.diagnostic(
      JSON.stringify({
        base64: encoded,
        rawSavingPct: 100 * (1 - jpeg.length / encoded),
        binaryVsBase64Pct: 100 * (1 - current / encoded),
        encryptedSavingPct: 100 * (1 - current / legacy),
      }),
    );
    if (jpeg.length >= 65536) {
      assert.ok(current / encoded < 0.76 && current / encoded > 0.74);
      assert.ok(current / legacy < 0.6);
    }
  },
);

test(
  'holding all binary chunks leaves urgent and control duplex free, including during capture',
  timeout,
  async (t) => {
    const blocked = Promise.withResolvers();
    const release = Promise.withResolvers();
    let stall = false;
    const { send, native } = await setup(t, {
      intercept(options, attach) {
        const stream = attach(options);
        return {
          ...stream,
          async onBinary(frame) {
            if (stall) {
              blocked.resolve();
              await release.promise;
            }
            return stream.onBinary(frame);
          },
        };
      },
    });
    exact(await send('observe'));
    const capture = Promise.withResolvers();
    const started = Promise.withResolvers();
    native.captureFrame = () => {
      started.resolve();
      return capture.promise;
    };
    let finished = false;
    const screenshot = send('screenshot').then((frame) => {
      finished = true;
      return frame;
    });
    await started.promise;
    assert.equal((await tap(send)).ok, true);
    stall = true;
    capture.resolve(native.frame);
    await blocked.promise;
    const times = [];
    for (let i = 0; i < 20; i++) {
      const start = performance.now();
      const [status, control] = await Promise.all([send('status'), tap(send)]);
      assert.equal(status.status, 'running');
      assert.equal(control.ok, true);
      times.push(performance.now() - start);
    }
    assert.equal(finished, false);
    t.diagnostic(
      '20 urgent + 20 controls completed before screen release, max pair ms=' +
        Math.max(...times).toFixed(2),
    );
    release.resolve();
    exact(await screenshot);
  },
);

test(
  'stopping preview during a stalled binary upload cannot restore an expired baseline',
  timeout,
  async (t) => {
    const held = Promise.withResolvers();
    const release = Promise.withResolvers();
    const { native, send } = await setup(t, {
      intercept(options, attach) {
        const stream = attach(options);
        return {
          ...stream,
          async onBinary(frame) {
            held.resolve();
            await release.promise;
            return stream.onBinary(frame);
          },
        };
      },
    });
    await native.setPreview(true, 'speed', 720, 'high', 1000, false, 'color');
    await held.promise;
    await native.setPreview(false);
    await send('status');
    release.resolve();
    exact(await send('screenshot'));
    assert.equal((await send('preview')).error, 'preview_unavailable');
  },
);

test(
  'concurrent screenshots preserve a pending keyboard input and one confirmed HID fallback',
  timeout,
  async (t) => {
    const { send, native } = await setup(t);
    native.connectHardware();
    exact(await send('observe'));
    const started = Promise.withResolvers();
    const pending = Promise.withResolvers();
    native.injectText = () => {
      started.resolve();
      return pending.promise;
    };
    const input = send('input_text', { text: 'hello' });
    await started.promise;
    exact(await send('screenshot'));
    pending.resolve({ status: 'unavailable' });
    assert.equal((await input).performed, true);
    assert.deepEqual(
      native.commands.map(({ command }) => command.cmd),
      ['type_ascii'],
    );
  },
);

test(
  'queued iOS inputs retain order and cannot run after cancellation or emergency stop',
  timeout,
  async (t) => {
    const { send, native } = await setup(t);
    native.connectHardware();
    exact(await send('observe'));
    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const dispatch = native.hardwareCommand;
    const issued = [];
    native.hardwareCommand = async (revision, command) => {
      issued.push(command.cmd);
      if (command.cmd === 'tap') {
        started.resolve();
        await resume.promise;
      }
      return dispatch(revision, command);
    };
    const current = tap(send);
    await started.promise;
    const controller = new AbortController();
    const middle = assert.rejects(send('key', { key: 'enter' }, controller.signal), /unknown/);
    const last = tap(send);
    controller.abort();
    await middle;
    await send('status');
    assert.deepEqual(issued, ['tap']);
    const stop = send('estop');
    assert.equal((await last).error, 'cancelled');
    assert.equal((await current).error, 'cancelled');
    resume.resolve();
    assert.equal((await stop).hardware.estop, true);
    await send('status');
    assert.deepEqual(issued, ['tap', 'estop']);
  },
);
