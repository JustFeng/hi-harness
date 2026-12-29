import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createPeerSession } from '../dist/peer-session.js';

test('an older Runtime stop cannot establish remote relay policy', async (t) => {
  for (const forceHubRelay of [false, true]) {
    const paths = [];
    const session = createPeerSession({
      forceHubRelay,
      onHubPathChange: (path, reason) => paths.push({ path, reason }),
    });
    t.after(() => session.close());
    session.start(() => {});
    session.receive({ type: 'path', action: 'stop', unsupported: false });
    await session.ready;
    assert.deepEqual(paths.at(-1), { path: 'relay', reason: forceHubRelay ? 'forced' : undefined });
  }
});

async function gathering(t, stunUrl) {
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
    ...(stunUrl
      ? { stunUrl }
      : {
          discovery: {
            url: 'stun:hub.example.org:3478',
            username: 'a'.repeat(24),
            credential: 'b'.repeat(43),
          },
        }),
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

test('a Runtime-supplied external STUN mapping also releases the offer after settling', async (t) => {
  const pc = await gathering(t, 'stun:stun.example.net:3478');
  pc.add('srflx');
  await pc.offerAfter(150);
  pc.add('host');
  assert.match(await pc.offerAfter(50), /candidate:srflx\r\na=candidate:host/);
});

test('without a mapping, slow discovery gets its full bounded window', async (t) => {
  const pc = await gathering(t);
  pc.add('host');
  assert.equal(await pc.offerAfter(1100), undefined);
  assert.match(await pc.offerAfter(100), /candidate:host/);
});

const mapping =
  'candidate:1 1 udp 42 203.0.113.7 34851 typ srflx raddr 10.0.0.1 rport 3210 ufrag localSecret';
const publicAnswer =
  'm=application test\r\na=ice-pwd:remoteSecret\r\na=candidate:2 1 udp 43 198.51.100.7 55693 typ srflx raddr 192.168.1.1 rport 58788 ufrag privateRemote\r\n';

async function nativeAttempt(t, overrides = {}, cloudflareStun) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const diagnostic = [];
  const paths = [];
  const messages = [];
  const peer = Object.assign(new EventTarget(), {
    iceGatheringState: 'gathering',
    iceConnectionState: 'new',
    connectionState: 'new',
    createDataChannel: (label) => ({ label, readyState: 'connecting' }),
    createOffer: () => ({
      type: 'offer',
      sdp: 'm=application test\r\na=mid:0\r\na=ice-ufrag:localSecret\r\n',
    }),
    async setLocalDescription(value) {
      this.candidate(mapping);
      this.candidate(mapping);
      this.candidate(mapping.replace('34851', '12345').replace('localSecret', 'wrongGeneration'));
      this.candidate(mapping.replace('34851', '12346'), '1');
      this.localDescription = value;
    },
    candidate(line, mid = '0') {
      this.dispatchEvent(
        Object.assign(new Event('icecandidate'), {
          candidate: { candidate: line, sdpMid: mid, sdpMLineIndex: 0 },
        }),
      );
    },
    async setRemoteDescription(value) {
      this.remoteDescription = value;
    },
    close() {
      this.closed = true;
    },
    ...overrides,
  });
  const session = createPeerSession({
    createHubPeer: async () => peer,
    onHubPathChange: (path) => paths.push(path),
    onHubDiagnostic: (event) => diagnostic.push(event),
  });
  t.after(() => session.close());
  session.start((msg) => messages.push(msg));
  session.receive({
    type: 'path',
    action: 'config',
    cloudflareStun,
    discovery: {
      url: 'stun:hub.example.org:3478',
      username: 'a'.repeat(24),
      credential: 'b'.repeat(43),
    },
  });
  await setImmediate();
  const tick = async (ms) => {
    t.mock.timers.tick(ms);
    await setImmediate();
  };
  return { peer, diagnostic, session, messages, tick, paths };
}

test('native candidates arriving before setLocalDescription resolves survive a stale SDP snapshot once', async (t) => {
  const { tick, messages, peer, diagnostic } = await nativeAttempt(t);
  await tick(199);
  assert.equal(messages.length, 1);
  await tick(1);
  assert.equal(messages[1].action, 'offer');
  assert.equal(messages[1].sdp, peer.localDescription.sdp + 'a=' + mapping + '\r\n');
  peer.candidate(mapping.replace('34851', '34852'));
  assert.equal(diagnostic.at(-1).details.late, true);
  assert.equal(diagnostic.find((e) => e.event === 'offer.sent').details.candidates[0].port, 34851);
});

test('dual discovery retains a slower public mapping within the existing ICE deadline', async (t) => {
  const { tick, messages, peer, diagnostic } = await nativeAttempt(t, {}, true);
  await tick(350);
  assert.equal(messages.length, 1);
  const later = mapping.replace('203.0.113.7 34851', '198.51.100.12 41012');
  peer.candidate(later);
  await tick(850);
  assert.equal(messages[1].action, 'offer');
  assert.equal(
    messages[1].sdp,
    peer.localDescription.sdp + 'a=' + mapping + '\r\na=' + later + '\r\n',
  );
  assert.deepEqual(diagnostic.find((e) => e.event === 'config').details, {
    source: 'runtime_hub',
    port: 3478,
    cloudflareStun: true,
    cloudflarePort: 3478,
  });
});

test('ICE diagnostics distinguish the received, applied and checked endpoints without credentials', async (t) => {
  const { tick, diagnostic, peer, session, paths } = await nativeAttempt(t, {
    async getStats() {
      return new Map([
        [
          'l',
          {
            id: 'l',
            type: 'local-candidate',
            candidateType: 'host',
            protocol: 'udp',
            address: '2001:db8::1',
            port: 3210,
            networkType: 'cellular',
            usernameFragment: 'statsSecret',
          },
        ],
        [
          'r',
          {
            id: 'r',
            type: 'remote-candidate',
            candidateType: 'srflx',
            protocol: 'udp',
            ip: '198.51.100.7',
            port: 55693,
          },
        ],
        [
          'p',
          {
            type: 'candidate-pair',
            localCandidateId: 'l',
            remoteCandidateId: 'r',
            state: 'in-progress',
            nominated: 0,
            requestsSent: 3,
            requestsReceived: 1,
            responsesSent: 1,
            responsesReceived: 0,
            bytesSent: 10,
            bytesReceived: 11,
          },
        ],
      ]);
    },
  });
  await tick(200);
  session.receive({ type: 'path', action: 'answer', sdp: publicAnswer });
  await setImmediate();
  peer.onicecandidateerror({
    errorCode: 701,
    port: 3210,
    address: '10.0.0.1',
    errorText: 'errorSecret',
    url: 'turn:private',
  });
  peer.iceConnectionState = 'disconnected';
  peer.oniceconnectionstatechange();
  assert.equal(peer.closed, undefined);
  await tick(4300);
  await session.ready;
  assert.equal(peer.closed, true);
  const event = (name) => diagnostic.find((e) => e.event === name);
  assert.equal(event('config').connectionId, 'a'.repeat(24));
  assert.deepEqual(event('config').details, { source: 'runtime_hub', port: 3478 });
  assert.equal(event('answer.applied').details.candidates[0].port, 55693);
  assert.deepEqual(event('answer.received').details, event('answer.applied').details);
  assert.equal(event('icecandidateerror').details.errorCode, 701);
  const { local, remote, ...pair } = event('stats').details.pairs[0];
  assert.equal(local.networkType, 'cellular');
  assert.equal(local.address, '2001:db8::1');
  assert.equal(remote.port, 55693);
  assert.deepEqual(JSON.parse(JSON.stringify(pair)), {
    state: 'in-progress',
    nominated: false,
    requestsSent: 3,
    requestsReceived: 1,
    responsesSent: 1,
    responsesReceived: 0,
    bytesSent: 10,
    bytesReceived: 11,
  });
  assert.equal(event('fallback').details.reason, 'timeout_ice_checks');
  assert.deepEqual(paths, ['probing', 'fallback']);
  assert.doesNotMatch(
    JSON.stringify(diagnostic),
    /Secret|privateRemote|b{43}|turn:|ice-pwd|ufrag|candidate:|m=application/,
  );
});

test('a native answer rejection falls back immediately and a late answer cannot revive the peer', async (t) => {
  let attempts = 0;
  const { tick, session, diagnostic, peer } = await nativeAttempt(t, {
    async setRemoteDescription() {
      attempts++;
      throw new Error(publicAnswer);
    },
  });
  await tick(200);
  session.receive({ type: 'path', action: 'answer', sdp: publicAnswer });
  await session.ready;
  session.receive({ type: 'path', action: 'answer', sdp: publicAnswer });
  assert.equal(peer.closed, true);
  assert.equal(attempts, 1);
  assert.equal(diagnostic.find((e) => e.event === 'fallback').details.reason, 'answer_rejected');
  assert.doesNotMatch(JSON.stringify(diagnostic), /remoteSecret/);
});
