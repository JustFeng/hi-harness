import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createPeerSession } from '../dist/peer-session.js';

async function gathering(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const peer = Object.assign(new EventTarget(), {
    iceGatheringState: 'gathering',
    createDataChannel: (label) => ({ label, readyState: 'connecting' }),
    createOffer: () => ({ type: 'offer', sdp: 'm=application test' }),
    setLocalDescription(value) {
      this.localDescription = value;
    },
    close() {},
  });
  const session = createPeerSession({ createHubPeer: async () => peer });
  t.after(() => session.close());
  const signals = [];
  session.start((message) => signals.push(message));
  session.receive({
    type: 'path',
    action: 'config',
    discovery: {
      url: 'stun:hub.example.org:3478',
      username: 'a'.repeat(24),
      credential: 'b'.repeat(43),
    },
  });
  await setImmediate();
  return {
    add(type) {
      peer.localDescription.sdp += '\r\na=candidate:' + type;
      peer.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: { type } }));
    },
    async offerAfter(ms) {
      t.mock.timers.tick(ms);
      await setImmediate();
      return signals.find((message) => message.action === 'offer')?.sdp;
    },
  };
}

test('a mapped candidate leaves time for TCP without waiting for stalled interfaces', async (t) => {
  const pc = await gathering(t);
  pc.add('srflx');
  assert.equal(await pc.offerAfter(100), undefined);
  pc.add('host');
  assert.match(await pc.offerAfter(250), /candidate:srflx\r\na=candidate:host/);
});

test('without a mapping, slow discovery gets its full bounded window', async (t) => {
  const pc = await gathering(t);
  pc.add('host');
  assert.equal(await pc.offerAfter(1100), undefined);
  assert.match(await pc.offerAfter(100), /candidate:host/);
});
