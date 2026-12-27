import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { isIP } from 'node:net';
import { bindingReply, challenge, parseRequest, verifyAndDenyAllocation } from './stun-packets.js';

const PROBE_MS = 5000;
const MAX_PENDING = 4096;

export function stunSettings({ host, port, bind } = {}, ephemeral) {
  if (
    host !== undefined &&
    (typeof host !== 'string' ||
      host.length > 253 ||
      !(
        isIP(host) ||
        (host.startsWith('[') && host.endsWith(']') && isIP(host.slice(1, -1)) === 6) ||
        (!/^[0-9.]+$/.test(host) &&
          host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))
      ))
  )
    throw new Error('Invalid STUN host');
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535))
    throw new Error('Invalid STUN port');
  if (bind !== undefined && !isIP(bind)) throw new Error('Invalid STUN bind address');
  return { host, port: port ?? (ephemeral ? 0 : 3478), bind };
}

export async function listenStun({ host, port, bind }, address, hosts) {
  const socket = createSocket(isIP(bind ?? address) === 6 ? 'udp6' : 'udp4');
  const grants = new Map();
  const pending = new Map();
  const rates = new Map();
  let packets = 0;
  let bindings = 0;
  let available = false;
  function live(grant, now) {
    if (!grant || grant.until <= now || hosts.get(grant.hostId) !== grant.entry) return false;
    const { ws, paths, expiresAt } = grant.entry;
    return (
      ws.readyState === ws.OPEN &&
      (expiresAt == null || expiresAt > now) &&
      paths.get(grant.id)?.state === 'probing'
    );
  }
  // WebRTC sends a bare Binding and a TURN challenge on a shared UDP socket.
  // Require proof on that exact address and port, in either order. Never trust an IP alone.
  socket.on('message', (packet, peer) => {
    if (!available || !grants.size || !peer.port) return;
    const now = Date.now();
    const count = rates.get(peer.address) ?? 0;
    if (count >= 128 || packets >= MAX_PENDING) return;
    packets++;
    rates.set(peer.address, count + 1);
    const req = parseRequest(packet);
    if (!req) return;
    const tuple = peer.address + '/' + peer.port;
    let attempt = pending.get(tuple);
    if (!attempt || attempt.until <= now) {
      if (pending.size >= MAX_PENDING || req.kind === 'proof') return;
      attempt = { until: now + PROBE_MS, replies: 0 };
      pending.set(tuple, attempt);
    }
    const send = (data) =>
      socket.send(data, peer.port, peer.address, () => {
        // Datagram delivery is best effort. ICE handles retransmission and timeout.
      });
    if (req.kind === 'challenge') {
      attempt.nonce ??= randomBytes(12).toString('base64url');
      return send(challenge(req.header, Buffer.from(attempt.nonce)));
    }
    let denied;
    if (req.kind === 'proof') {
      const grant = grants.get(req.id);
      if (!live(grant, now) || !attempt.nonce || req.nonce.toString() !== attempt.nonce) return;
      try {
        denied = verifyAndDenyAllocation(req, grant.entry.stunSecret);
      } catch {
        // The legacy TURN password algorithm may be unavailable in restricted crypto builds.
        return;
      }
      if (!denied) return;
      attempt.grant = grant;
    } else {
      if (attempt.binding && !attempt.binding.equals(req.header)) return;
      attempt.binding = Buffer.from(req.header);
    }
    if (attempt.binding && live(attempt.grant, now) && attempt.replies < 3) {
      send(bindingReply(attempt.binding, peer));
      attempt.replies++;
      bindings++;
    }
    if (denied) send(denied);
  });
  const listening = await new Promise((resolve) => {
    socket.on('error', () => {
      available = false;
      console.warn('Hub UDP discovery unavailable. The Hub relay remains available.');
      resolve(false);
    });
    socket.bind(port, bind ?? address, () => resolve(true));
  });
  if (!listening) {
    socket.close();
    return;
  }
  available = true;
  const timer = setInterval(() => {
    packets = 0;
    rates.clear();
    const now = Date.now();
    for (const [id, grant] of grants) if (!live(grant, now)) grants.delete(id);
    for (const [key, attempt] of pending) if (attempt.until <= now) pending.delete(key);
  }, 1000);
  timer.unref();
  const bound = socket.address().port;
  return {
    port: bound,
    policy(entry) {
      if (!available) return;
      entry.stunSecret = randomBytes(32).toString('base64url');
      return { host, port: bound, secret: entry.stunSecret };
    },
    authorize(hostId, entry, { connectionId: id, deviceId, state, stun }) {
      if (
        !entry.stunSecret ||
        state !== 'probing' ||
        stun !== true ||
        typeof id !== 'string' ||
        !/^[a-f0-9]{24}$/.test(id)
      )
        return;
      const path = entry.paths.get(id);
      if (
        path?.state !== 'probing' ||
        path.deviceId !== deviceId ||
        grants.size >= MAX_PENDING ||
        grants.has(id)
      )
        return;
      grants.set(id, { id, entry, hostId, until: Date.now() + PROBE_MS });
    },
    stats: () => ({ available, bindings }),
    close() {
      clearInterval(timer);
      available = false;
      grants.clear();
      pending.clear();
      return new Promise((resolve) => socket.close(resolve));
    },
  };
}
