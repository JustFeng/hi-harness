import { type HubIceServer, type HubPeerOptions, isHubStunUrl } from './hub-peer.js';
import { monitorPeer } from './peer-quality.js';
import { peerWire } from './peer-wire.js';
import type { SecureHost } from './server.js';

type State = 'probing' | 'udp' | 'tcp' | 'p2p' | 'forced' | 'fallback' | 'unsupported' | 'closed';
type Discovery = { url: string; username: string; credential: string };
type Signal = {
  type: 'path';
  action: 'start' | 'config' | 'offer' | 'answer' | 'stop' | 'probe' | 'degraded';
  quality?: 1;
  stunVersion?: 1;
  discovery?: Discovery;
  sample?: number;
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
  discovery?: Discovery;
  report(state: State, reason?: 'quality', stun?: true): void;
}
const label = 'hh-hub-v1';

// A separate authenticated Hub stream owns one attempt and the resulting path.
// Discovery credentials stay inside the paired, encrypted signaling channel.
export function createPeerSession(options: HubPeerOptions, host?: Host) {
  let resolve!: () => void;
  const ready = new Promise<void>((done) => {
    resolve = done;
  });
  let pc: RTCPeerConnection | undefined;
  let wire: ReturnType<typeof peerWire> | undefined;
  let monitor: ReturnType<typeof monitorPeer> | undefined;
  let quality = false;
  let discovery: Discovery | undefined;
  let degraded = false;
  let send: Send | undefined;
  let phase: 'new' | 'waiting' | 'gathering' | 'connecting' | 'active' | 'stopped' | 'closed' =
    'new';
  let state: State = 'probing';
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let finishGathering: (() => void) | undefined;
  const timeout = setTimeout(() => stop(), 4500);
  function report(next: State) {
    if (!host && options.onHubPathChange && !degraded) {
      if (next === 'closed' || next === 'fallback') {
        if (state !== 'fallback' && state !== 'unsupported' && state !== 'forced')
          options.onHubPathChange(wire ? 'fallback' : 'relay');
      } else {
        options.onHubPathChange(next === 'unsupported' || next === 'forced' ? 'relay' : next);
      }
    }
    state = next;
    host?.report(
      next,
      next === 'fallback' && degraded ? 'quality' : undefined,
      next === 'probing' && discovery ? true : undefined,
    );
  }
  function stop(reason: State = 'fallback', notify = true) {
    if (phase === 'closed' || (phase === 'stopped' && reason !== 'closed')) return;
    phase = reason === 'closed' ? 'closed' : 'stopped';
    clearTimeout(timeout);
    monitor?.close();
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
    function probe(sample: number) {
      if (pc !== peer) return;
      try {
        dc.send('?' + sample);
      } catch {
        fail();
      }
    }
    const open = () => {
      if (wire || pc !== peer) return;
      clearTimeout(timeout);
      if (quality && !host) {
        monitor = monitorPeer(
          probe,
          (sample) => send?.({ type: 'path', action: 'probe', sample }),
          () => {
            degraded = true;
            monitor?.close();
            options.onHubPathChange?.('quality');
            send?.({ type: 'path', action: 'degraded' });
            wire?.retire();
          },
        );
      }
      wire = peerWire(dc, fail, host, quality && host ? { peerEcho: probe } : monitor);
      phase = 'active';
      resolve();
      if (!host && !options.onHubPathChange) return;
      report('p2p');
      // Some implementations omit candidate statistics. Keep the protocol unknown in that case.
      void peer.getStats?.().then(
        (stats) => {
          if (pc !== peer || degraded) return;
          let selected: string | undefined;
          stats.forEach((entry) => {
            if (entry.type === 'transport' && entry.selectedCandidatePairId)
              selected = entry.selectedCandidatePairId;
          });
          stats.forEach((pair) => {
            if (
              pair.type !== 'candidate-pair' ||
              pair.state !== 'succeeded' ||
              (selected ? pair.id !== selected : !pair.nominated)
            )
              return;
            let protocol: unknown;
            stats.forEach((entry) => {
              if (entry.id === pair.localCandidateId) protocol = entry.protocol;
            });
            if (protocol === 'udp' || protocol === 'tcp') report(protocol);
          });
        },
        () => {
          if (pc === peer && !degraded) report('p2p');
        },
      );
    };
    dc.onopen = open;
    if (dc.readyState === 'open') open();
  }
  async function negotiate(stunUrl?: string, offer?: string) {
    phase = 'gathering';
    const url = discovery?.url ?? stunUrl;
    if (url !== undefined && !isHubStunUrl(url)) return fail();
    const servers: HubIceServer[] = url ? [{ urls: url }] : [];
    if (discovery !== undefined) {
      if (
        !discovery ||
        !url ||
        typeof discovery.username !== 'string' ||
        typeof discovery.credential !== 'string' ||
        !/^[0-9a-f]{24}$/.test(discovery.username) ||
        !/^[a-zA-Z0-9_-]{43}$/.test(discovery.credential)
      )
        return fail();
      // A STUN URL cannot carry credentials. Authenticate the same UDP socket via TURN.
      servers.push({
        urls: 'turn:' + url.slice(5) + '?transport=udp',
        username: discovery.username,
        credential: discovery.credential,
      });
    }
    let peer: RTCPeerConnection;
    try {
      peer = (await options.createHubPeer!(servers)) as RTCPeerConnection;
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
        let settle: ReturnType<typeof setTimeout> | undefined;
        // A mapped candidate can be ready while unrelated interfaces are still
        // waiting. Allow late TCP and secondary addresses a short window.
        const candidate = (event: RTCPeerConnectionIceEvent) => {
          if (event.candidate?.type !== 'srflx') return;
          clearTimeout(settle);
          settle = setTimeout(finish, 200);
        };
        const finish = () => {
          clearTimeout(wait);
          clearTimeout(settle);
          if (discovery) peer.removeEventListener?.('icecandidate', candidate);
          finishGathering = undefined;
          peer.onicegatheringstatechange = null;
          done();
        };
        const wait = setTimeout(finish, 1200);
        finishGathering = finish;
        if (discovery) peer.addEventListener?.('icecandidate', candidate);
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
    // A data channel close may race the final reason on the separate control stream.
    if (
      message.action === 'degraded' &&
      quality &&
      host &&
      (phase === 'active' || state === 'fallback')
    ) {
      degraded = true;
      return report('fallback');
    }
    if (phase === 'closed' || phase === 'stopped') return;
    if (message.action === 'probe' && quality && phase === 'active') {
      const sample = message.sample;
      if (typeof sample !== 'number' || !Number.isSafeInteger(sample) || sample < 1) return;
      if (host) send?.({ type: 'path', action: 'probe', sample });
      else monitor?.relayEcho(sample);
      return;
    }
    if (message.action === 'stop')
      return stop(message.unsupported ? 'unsupported' : 'fallback', false);
    if (host && phase === 'new' && message.action === 'start') {
      heartbeat = setInterval(() => report(state), 30_000);
      if (options.forceHubRelay || message.force) return stop('forced');
      if (!options.createHubPeer) return stop('unsupported');
      phase = 'waiting';
      quality = message.quality === 1;
      if (message.stunVersion === 1) discovery = host.discovery;
      report('probing');
      send?.({
        type: 'path',
        action: 'config',
        ...(quality ? { quality: 1 } : {}),
        ...(discovery ? { discovery } : {}),
        ...(host.stunUrl ? { stunUrl: host.stunUrl } : {}),
      });
      return;
    }
    if (!host && phase === 'waiting' && message.action === 'config') {
      if (!options.createHubPeer || options.forceHubRelay) return fail();
      quality = message.quality === 1;
      discovery = message.discovery;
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
      return degraded ? undefined : wire;
    },
    fallback: fail,
    start(transmit: Send) {
      send = transmit;
      if (!host && phase === 'new') {
        phase = 'waiting';
        options.onHubPathChange?.(options.forceHubRelay ? 'relay' : 'probing');
        send({
          type: 'path',
          action: 'start',
          force: options.forceHubRelay === true,
          quality: 1,
          stunVersion: 1,
        });
      }
    },
    receive,
    close() {
      stop('closed', false);
    },
  };
}
export type PeerSession = ReturnType<typeof createPeerSession>;
