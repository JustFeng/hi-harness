import { type HubPeerOptions, isHubStunUrl } from './hub-peer.js';
import { peerWire } from './peer-wire.js';
import type { SecureHost } from './server.js';

type State = 'probing' | 'udp' | 'tcp' | 'p2p' | 'forced' | 'fallback' | 'unsupported' | 'closed';
type Signal = {
  type: 'path';
  action: 'start' | 'config' | 'offer' | 'answer' | 'stop';
  force?: boolean;
  stunUrl?: string;
  sdp?: string;
  unsupported?: boolean;
};
type Send = (message: Signal) => void;
interface Host {
  secureHost: SecureHost;
  deviceId: string;
  stunUrl?: string;
  report(state: State): void;
}
const label = 'hh-hub-v1';

// A separate authenticated Hub stream owns one attempt and the resulting path.
// There is no public/default ICE service and no TURN fallback.
export function createPeerSession(options: HubPeerOptions, host?: Host) {
  let resolve!: () => void;
  const ready = new Promise<void>((done) => {
    resolve = done;
  });
  let pc: RTCPeerConnection | undefined;
  let wire: ReturnType<typeof peerWire> | undefined;
  let send: Send | undefined;
  let phase: 'new' | 'waiting' | 'gathering' | 'connecting' | 'active' | 'stopped' | 'closed' =
    'new';
  let state: State = 'probing';
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let finishGathering: (() => void) | undefined;
  const timeout = setTimeout(() => stop(), 4500);
  function report(next: State) {
    state = next;
    host?.report(next);
  }
  function stop(reason: State = 'fallback', notify = true) {
    if (phase === 'closed' || (phase === 'stopped' && reason !== 'closed')) return;
    phase = reason === 'closed' ? 'closed' : 'stopped';
    clearTimeout(timeout);
    finishGathering?.();
    if (phase === 'closed') clearInterval(heartbeat);
    if (notify && phase !== 'closed')
      send?.({ type: 'path', action: 'stop', unsupported: reason === 'unsupported' });
    report(reason);
    const closing = wire;
    wire = undefined;
    closing?.close();
    const peer = pc;
    pc = undefined;
    peer?.close();
    resolve();
  }
  const fail = () => stop();
  function attach(dc: RTCDataChannel, peer: RTCPeerConnection) {
    if (pc !== peer || dc.label !== label || wire) return dc.close();
    dc.onclose = dc.onerror = fail;
    const open = () => {
      if (wire || pc !== peer) return;
      clearTimeout(timeout);
      wire = peerWire(dc, fail, host);
      phase = 'active';
      resolve();
      if (!host) return;
      report('p2p');
      // Some implementations omit candidate statistics. Keep the protocol unknown in that case.
      void peer.getStats().then(
        (stats) => {
          if (pc !== peer) return;
          stats.forEach((pair) => {
            if (pair.type !== 'candidate-pair' || !pair.nominated || pair.state !== 'succeeded')
              return;
            let protocol: unknown;
            stats.forEach((entry) => {
              if (entry.id === pair.localCandidateId) protocol = entry.protocol;
            });
            if (protocol === 'udp' || protocol === 'tcp') report(protocol);
          });
        },
        () => {
          if (pc === peer) report('p2p');
        },
      );
    };
    dc.onopen = open;
    if (dc.readyState === 'open') open();
  }
  async function negotiate(stunUrl?: string, offer?: string) {
    phase = 'gathering';
    if (stunUrl !== undefined && !isHubStunUrl(stunUrl)) return fail();
    let peer: RTCPeerConnection;
    try {
      peer = (await options.createHubPeer!(
        stunUrl ? [{ urls: stunUrl }] : [],
      )) as RTCPeerConnection;
    } catch {
      return stop('unsupported');
    }
    if (phase !== 'gathering') return peer.close();
    pc = peer;
    peer.oniceconnectionstatechange = () => {
      if (['failed', 'disconnected', 'closed'].includes(peer.iceConnectionState)) fail();
    };
    if (host) {
      peer.ondatachannel = (event) => attach(event.channel, peer);
      await peer.setRemoteDescription({ type: 'offer', sdp: offer! });
    } else {
      attach(peer.createDataChannel(label, { ordered: true }), peer);
    }
    if (pc !== peer) return;
    const desc = host ? await peer.createAnswer() : await peer.createOffer();
    if (pc !== peer) return;
    await peer.setLocalDescription(desc);
    // Bound non-trickle gathering so a slow STUN server cannot hold up relay.
    if (peer.iceGatheringState !== 'complete')
      await new Promise<void>((done) => {
        const finish = () => {
          clearTimeout(wait);
          finishGathering = undefined;
          peer.onicegatheringstatechange = null;
          done();
        };
        const wait = setTimeout(finish, 1200);
        finishGathering = finish;
        peer.onicegatheringstatechange = () => {
          if (peer.iceGatheringState === 'complete') finish();
        };
      });
    if (pc !== peer) return;
    const sdp = peer.localDescription?.sdp;
    if (!sdp || sdp.length > 65536) return fail();
    phase = 'connecting';
    send?.({ type: 'path', action: host ? 'answer' : 'offer', sdp });
  }
  function receive(message: Signal) {
    if (phase === 'closed' || phase === 'stopped') return;
    if (message.action === 'stop')
      return stop(message.unsupported ? 'unsupported' : 'fallback', false);
    if (host && phase === 'new' && message.action === 'start') {
      heartbeat = setInterval(() => host.report(state), 30_000);
      if (options.forceHubRelay || message.force) return stop('forced');
      if (!options.createHubPeer) return stop('unsupported');
      phase = 'waiting';
      report('probing');
      send?.({
        type: 'path',
        action: 'config',
        ...(host.stunUrl ? { stunUrl: host.stunUrl } : {}),
      });
      return;
    }
    if (!host && phase === 'waiting' && message.action === 'config') {
      if (!options.createHubPeer || options.forceHubRelay) return fail();
      void negotiate(message.stunUrl).catch(fail);
      return;
    }
    const sdp = message.sdp;
    if (
      typeof sdp !== 'string' ||
      sdp.length > 65536 ||
      !/^m=application /m.test(sdp) ||
      /^m=(?!application )/m.test(sdp)
    )
      return fail();
    if (host && phase === 'waiting' && message.action === 'offer') {
      void negotiate(host.stunUrl, sdp).catch(fail);
    } else if (!host && phase === 'connecting' && message.action === 'answer' && pc) {
      void pc.setRemoteDescription({ type: 'answer', sdp }).catch(fail);
    } else fail();
  }
  return {
    ready,
    get channel() {
      // Native adapters can silently discard sends between "closing" and the close event.
      if (wire && !wire.open) fail();
      return wire;
    },
    fallback: fail,
    start(transmit: Send) {
      send = transmit;
      if (!host && phase === 'new') {
        phase = 'waiting';
        send({ type: 'path', action: 'start', force: options.forceHubRelay === true });
      }
    },
    receive,
    close() {
      stop('closed', false);
    },
  };
}
export type PeerSession = ReturnType<typeof createPeerSession>;
