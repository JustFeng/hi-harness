import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { sharingFixture } from './ios-executor-fixture.mjs';
import { iosLoopback } from './ios-executor-loopback.mjs';

for (const mode of ['hub', 'direct-e2ee']) {
  test(
    'iOS executor over ' + mode + ' returns frames, gates actions and cancels in flight',
    { timeout: 20000 },
    async (t) => {
      // Supply an exported CaptureCore XCTest JPEG when available. CI also exercises fragmentation without Xcode.
      const bytes = process.env.HH_IOS_CUA_FRAME
        ? await readFile(process.env.HH_IOS_CUA_FRAME)
        : Buffer.alloc(65536, 37);
      const previewBytes = process.env.HH_IOS_PREVIEW_FRAME
        ? await readFile(process.env.HH_IOS_PREVIEW_FRAME)
        : Buffer.alloc(300000, 43);
      const grayBytes = process.env.HH_IOS_GRAYSCALE_FRAME
        ? await readFile(process.env.HH_IOS_GRAYSCALE_FRAME)
        : Buffer.alloc(24000, 57);
      const native = sharingFixture(bytes, previewBytes, grayBytes);
      let binaryChunks = 0;
      const { send, wire } = await iosLoopback(t, mode, native, {
        intercept(options, attach) {
          const stream = attach(options);
          return {
            ...stream,
            onBinary(bytes) {
              binaryChunks++;
              return stream.onBinary(bytes);
            },
          };
        },
      });
      assert.equal((await send('status')).capabilities.visualOnly, true);
      assert.equal((await send('observe')).error, 'stopped');
      native.change('running');
      const start = performance.now();
      const frame = await send('observe');
      const upload = performance.now();
      assert.ok(binaryChunks > 0, mode + ' used the negotiated binary screen channel');
      assert.equal(frame.image.mimeType, 'image/jpeg');
      assert.deepEqual(Buffer.from(frame.image.data, 'base64'), bytes);
      const receipt = await send('tap', {
        x: 360,
        y: 779,
        appId: frame.appId,
        windowId: frame.windowId,
      });
      assert.equal(receipt.loopback, true);
      assert.equal(receipt.performed, false);
      assert.equal(receipt.trajectory[0].x, 0.5);
      const action = performance.now();
      const second = await send('observe');
      const end = performance.now();
      assert.notEqual(second.windowId, frame.windowId);
      assert.equal(second.image.data, frame.image.data);
      const preview = (afterSeq = 0) => send('preview', { afterSeq });
      assert.equal((await preview()).error, 'preview_unavailable');
      await native.setPreview(true, 'quality', 1080, 'original', 200, true, 'color');
      async function awaitAck(count) {
        for (let i = 0; i < 400 && native.feedback.length < count; i++) await sleep(10);
        assert.equal(native.feedback[count - 1]?.accepted, true);
      }
      await awaitAck(1);
      const live = await preview();
      assert.deepEqual(Buffer.from(live.image.data, 'base64'), previewBytes);
      assert.equal(live.currentQuality, 'original');
      assert.equal(live.currentResolution, 1080);
      assert.equal(live.currentColor, 'color');
      assert.ok(live.ttlMs >= 3000);
      await awaitAck(live.frameSeq + 1);
      const heartbeat = await preview(live.frameSeq);
      assert.ok(heartbeat.frameSeq > live.frameSeq);
      assert.equal(heartbeat.unchanged, true);
      assert.equal(heartbeat.image, undefined);
      assert.equal(heartbeat.rttMs, native.feedback[heartbeat.frameSeq - 2].rtt);
      assert.equal((await preview()).image.data, live.image.data);
      assert.equal((await send('tap', { x: 2, y: 4 })).windowId, second.windowId);
      const nextAck = native.feedback.length + 1;
      await native.setPreview(true, 'speed', 480, 'low', 200, true, 'grayscale');
      await awaitAck(nextAck);
      const gray = await preview(heartbeat.frameSeq);
      assert.equal(gray.currentColor, 'grayscale');
      assert.equal(gray.currentResolution, 480);
      assert.deepEqual(Buffer.from(gray.image.data, 'base64'), grayBytes);
      t.diagnostic(mode + ' grayscale_bytes=' + grayBytes.length);
      assert.equal((await send('screenshot')).image.data, frame.image.data);
      await native.setPreview(false);
      await send('status');
      assert.equal((await preview()).error, 'preview_unavailable');
      t.diagnostic(
        mode +
          ' preview_bytes=' +
          previewBytes.length +
          ' preview_ack_ms=' +
          native.feedback[0].rtt +
          ' heartbeat=' +
          JSON.stringify(heartbeat),
      );
      t.diagnostic(
        mode +
          ' bytes=' +
          bytes.length +
          ' observe_ms=' +
          (upload - start).toFixed(1) +
          ' tap_ms=' +
          (action - upload).toFixed(1) +
          ' total_observe_tap_observe_ms=' +
          (end - start).toFixed(1),
      );
      for (const status of ['paused', 'takeover']) {
        native.change(status);
        assert.equal((await send('status')).status, status);
        assert.equal((await send('resume')).ok, false);
        assert.equal(
          (await send('tap', { x: 12, y: 10 })).error,
          status === 'paused' ? 'paused' : 'manual_control',
        );
        assert.equal((await send('observe')).ok, false);
        native.change('running');
        assert.equal((await send('tap', { x: 12, y: 10 })).error, 'observe_again');
        assert.equal((await send('observe')).ok, true);
      }
      assert.equal((await send('pause')).status, 'paused');
      assert.equal((await send('status')).canResume, true);
      assert.equal((await send('screenshot')).error, 'paused');
      assert.equal((await send('resume')).status, 'running');
      assert.equal((await send('screenshot')).image.data, frame.image.data);
      const started = Promise.withResolvers();
      const delayed = Promise.withResolvers();
      const cancelled = Promise.withResolvers();
      native.captureFrame = () => {
        started.resolve();
        return delayed.promise;
      };
      native.cancelFrame = () => cancelled.resolve();
      const controller = new AbortController();
      const pending = send('observe', {}, controller.signal);
      await started.promise;
      controller.abort();
      await assert.rejects(pending, /unknown/);
      await cancelled.promise;
      delayed.resolve(native.frame);
      assert.equal((await send('status')).status, 'running');
      assert.equal((await send('tap', { x: 12, y: 10 })).ok, false);
      native.connectHardware();
      const quality = await send('hardware_status');
      assert.equal(quality.hardware.rssi, -53);
      assert.equal(quality.hardware.lastCommandLatencyMs, 47);
      assert.equal(quality.capabilities.visualOnly, false);
      assert.equal(quality.hardware.devices, undefined);
      assert.equal(quality.hardware.selectedId, undefined);
      native.captureFrame = async () => native.frame;
      assert.equal((await send('observe')).ok, true);
      assert.equal((await send('click', { x: 360, y: 779 })).performed, true);
      assert.equal(native.commands.at(-1).command.x, 5000);
      assert.equal((await send('key', { keycode: 32, modifiers: 10 })).performed, true);
      assert.deepEqual(native.commands.at(-1).command, { cmd: 'key', keycode: 32, modifiers: 10 });
      for (const usage of ['vol_up', 'vol_down', 'power', 'lock']) {
        assert.equal((await send('consumer', { usage })).performed, true);
        assert.deepEqual(native.commands.at(-1).command, { cmd: 'consumer', usage });
      }
      const pasted = await send('type_text', { text: '加密输入' });
      assert.equal(native.commands.at(-1).command.cmd, 'paste');
      assert.equal(pasted.performed, true);
      assert.ok(!JSON.stringify(pasted).includes('加密输入'));
      const ascii = await send('input_text', { text: 'ABC' });
      assert.equal(ascii.performed, true);
      assert.deepEqual(native.commands.at(-1).command, { cmd: 'type_ascii', text: 'ABC' });
      const count = native.commands.length;
      native.injectText = async () => ({ status: 'delivered', id: 'receipt' });
      const delivered = await send('type_text', { text: '你好 🌍' });
      assert.equal(delivered.id, 'receipt');
      assert.equal(native.commands.length, count);
      assert.equal((await send('estop')).hardware.estop, true);
      assert.equal((await send('resume')).ok, false);
      assert.equal((await send('resume', { runId: 'ble' })).ok, false);
      assert.equal((await send('status')).hardware.estop, true);
      assert.equal((await send('tap', { x: 1, y: 1 })).error, 'observe_again');
      assert.equal((await send('stop')).status, 'stopped');
      assert.equal((await send('resume')).ok, false);
      assert.equal((await send('observe')).error, 'stopped');
      assert.equal((await send('release')).ok, true);
      if (mode === 'hub') {
        assert.ok(wire.length > 10);
        assert.ok(
          wire.every(
            (text) =>
              !text.includes(frame.image.data.slice(0, 128)) && !text.includes('ios.screen'),
          ),
        );
      }
    },
  );
}
