// react-native-webrtc 155 exposes the candidate line and media identifiers,
// but does not implement RTCIceCandidate.type.
export function candidateFields(line: string) {
  return line.trim().replace(/^a=/, '').split(/\s+/);
}

function mapped(candidate: RTCIceCandidate) {
  if (candidate.type) return candidate.type === 'srflx';
  const fields = candidateFields(candidate.candidate ?? '');
  return fields[6] === 'typ' && fields[7] === 'srflx';
}

// There is one data m-line and one ICE generation per Hub connection. A native
// completion may replace a newer event's localDescription with an older snapshot.
// Restore only candidates emitted by this peer for that same media section.
function withCandidates(sdp: string, events: RTCIceCandidate[]) {
  if (!events.length || sdp.match(/^m=/gm)?.length !== 1 || !/^m=application /m.test(sdp))
    return sdp;
  const mid = /^a=mid:(\S+)/m.exec(sdp)?.[1];
  const ufrag = /^a=ice-ufrag:(\S+)/m.exec(sdp)?.[1];
  const lines = sdp.trimEnd().split(/\r?\n/);
  const key = (line: string) => candidateFields(line).slice(0, 8).join(' ');
  const seen = new Set(lines.filter((line) => line.startsWith('a=candidate:')).map(key));
  const missing: string[] = [];
  for (const candidate of events) {
    const line = candidate.candidate;
    if (!line || !line.startsWith('candidate:') || /[\r\n]/.test(line)) continue;
    if (candidate.sdpMLineIndex != null && candidate.sdpMLineIndex !== 0) continue;
    if (candidate.sdpMid != null && candidate.sdpMid !== mid) continue;
    const generation = candidate.usernameFragment ?? /\bufrag (\S+)/.exec(line)?.[1];
    if (generation && generation !== ufrag) continue;
    if (candidateFields(line)[6] !== 'typ' || seen.has(key(line))) continue;
    missing.push('a=' + line);
    seen.add(key(line));
  }
  if (!missing.length) return sdp;
  const end = lines.indexOf('a=end-of-candidates');
  lines.splice(end < 0 ? lines.length : end, 0, ...missing);
  return lines.join('\r\n') + '\r\n';
}

export function gatherIce(peer: RTCPeerConnection, settleOnMapping: boolean) {
  const candidates: RTCIceCandidate[] = [];
  let finished = false;
  let started = false;
  let hasMapping = false;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let wait: ReturnType<typeof setTimeout> | undefined;
  let resolve!: (reason: string) => void;
  const result = new Promise<string>((done) => {
    resolve = done;
  });
  function finish(reason: string) {
    if (finished) return;
    finished = true;
    clearTimeout(wait);
    clearTimeout(settle);
    peer.removeEventListener?.('icecandidate', candidate);
    peer.onicegatheringstatechange = null;
    resolve(reason);
  }
  function mappedReady() {
    hasMapping = true;
    if (!started || !settleOnMapping) return;
    clearTimeout(settle);
    settle = setTimeout(() => finish('mapped'), 200);
  }
  function candidate(event: RTCPeerConnectionIceEvent) {
    if (!event.candidate) return;
    candidates.push(event.candidate);
    if (mapped(event.candidate)) mappedReady();
  }
  // Register before setLocalDescription. Both 'complete' and candidates can
  // arrive before its promise resolves on the React Native bridge.
  peer.addEventListener?.('icecandidate', candidate);
  peer.onicegatheringstatechange = () => {
    if (started && peer.iceGatheringState === 'complete') finish('complete');
  };
  return {
    cancel: () => finish('cancelled'),
    async setLocal(description: RTCSessionDescriptionInit) {
      await peer.setLocalDescription(description);
      if (!finished) {
        started = true;
        if (peer.iceGatheringState === 'complete') finish('complete');
        else {
          wait = setTimeout(() => finish('limit'), 1200);
          if (hasMapping || /^a=candidate:.* typ srflx\b/m.test(peer.localDescription?.sdp ?? ''))
            mappedReady();
        }
      }
      const reason = await result;
      return { reason, sdp: withCandidates(peer.localDescription?.sdp ?? '', candidates) };
    },
  };
}
