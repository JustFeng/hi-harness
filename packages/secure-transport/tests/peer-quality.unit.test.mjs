import assert from 'node:assert/strict';
import test from 'node:test';
import { monitorPeer } from '../dist/peer-quality.js';

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1 });
  t.mock.method(performance, 'now', () => Date.now());
  let peerDelay = 40;
  let hubDelay = 50;
  let samples = 0;
  let comparisons = 0;
  const fallback = t.mock.fn();
  const monitor = monitorPeer(
    (id) => {
      samples++;
      if (peerDelay !== null) setTimeout(() => monitor.peerEcho(id), peerDelay);
    },
    (id) => {
      comparisons++;
      if (hubDelay !== null) setTimeout(() => monitor.relayEcho(id), hubDelay);
    },
    fallback,
  );
  t.after(monitor.close);
  return {
    monitor,
    tick(ms, peer = 40, hub = 50) {
      peerDelay = peer;
      hubDelay = hub;
      // Keep both clocks in step as the probes schedule further comparisons.
      for (let elapsed = 0; elapsed < ms; elapsed += 10) t.mock.timers.tick(10);
    },
    samples: () => samples,
    comparisons: () => comparisons,
    switches: () => fallback.mock.callCount(),
  };
}

test('a single delayed sample, late echoes, and a slower or unavailable Hub keep the peer', (t) => {
  const watch = setup(t);
  watch.tick(1500, 2100);
  watch.tick(2000, 30);
  watch.tick(5000, 900, 800);
  watch.tick(5000, null, null);
  assert.ok(watch.comparisons() >= 5);
  assert.equal(watch.switches(), 0);
  watch.tick(5400, 930, 120);
  assert.equal(watch.switches(), 1);
});

test('healthy and idle paths avoid Hub probes, resume sampling on activity and stop when released', (t) => {
  const watch = setup(t);
  watch.tick(12000);
  assert.equal(watch.comparisons(), 0);
  const before = watch.samples();
  assert.ok(before > 0);
  watch.tick(6000);
  assert.equal(watch.samples(), before);
  watch.monitor.activity();
  watch.tick(1500, null);
  assert.ok(watch.samples() > before);
  assert.equal(watch.comparisons(), 1);
  const after = watch.samples();
  watch.monitor.close();
  watch.monitor.activity();
  watch.tick(20000, null);
  assert.equal(watch.samples(), after);
  assert.equal(watch.switches(), 0);
});
