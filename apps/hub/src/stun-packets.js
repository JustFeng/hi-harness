import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

// The Hub supports Binding and the UDP Allocate challenge only. It never allocates a relay.
const COOKIE = 0x2112a442;
const REALM = Buffer.from('hh');
const INTEGRITY = 0x0008;
const ERROR = 0x0009;
const FINGERPRINT = 0x8028;

function attribute(type, data) {
  const field = Buffer.alloc(4 + ((data.length + 3) & ~3));
  field.writeUInt16BE(type);
  field.writeUInt16BE(data.length, 2);
  field.set(data, 4);
  return field;
}

function response(header, type, ...fields) {
  const packet = Buffer.concat([header, ...fields]);
  packet.writeUInt16BE(type);
  packet.writeUInt16BE(packet.length - 20, 2);
  return packet;
}

export function parseRequest(packet) {
  if (
    packet.length < 20 ||
    packet.length > 1024 ||
    packet.length % 4 ||
    packet.readUInt32BE(4) !== COOKIE ||
    packet.readUInt16BE(2) !== packet.length - 20
  )
    return;
  const type = packet.readUInt16BE();
  if (type !== 1 && type !== 3) return;
  const fields = new Map();
  let signed;
  for (let i = 20; i < packet.length; ) {
    const id = packet.readUInt16BE(i);
    const len = packet.readUInt16BE(i + 2);
    const end = i + 4 + len;
    if (end > packet.length || fields.has(id) || (signed && id !== FINGERPRINT)) return;
    if (id === INTEGRITY) {
      if (len !== 20) return;
      // RFC 8489 §14.5 includes the integrity field in Length, but excludes it from the HMAC.
      signed = Buffer.from(packet.subarray(0, i));
      signed.writeUInt16BE(end - 20, 2);
    }
    fields.set(id, packet.subarray(i + 4, end));
    i = (end + 3) & ~3;
  }
  const header = packet.subarray(0, 20);
  if (type === 1) return fields.has(6) || signed ? undefined : { kind: 'binding', header };
  if (fields.get(0x19)?.[0] !== 17 || fields.get(0x19).length !== 4) return;
  if (!signed && !fields.has(6)) return { kind: 'challenge', header };
  if (!signed || !fields.get(0x14)?.equals(REALM) || !fields.has(0x15)) return;
  const id = fields.get(6)?.toString();
  if (/^[0-9a-f]{24}$/.test(id))
    return {
      kind: 'proof',
      header,
      id,
      signed,
      nonce: fields.get(0x15),
      mac: fields.get(INTEGRITY),
    };
}

export function challenge(header, nonce) {
  return response(
    header,
    0x0113,
    attribute(ERROR, [0, 0, 4, 1]),
    attribute(0x14, REALM),
    attribute(0x15, nonce),
  );
}

export function verifyAndDenyAllocation(request, secret) {
  const password = createHmac('sha256', secret).update(request.id).digest('base64url');
  // WebRTC's long-term credential mechanism (RFC 8489 §9.2.2, default password algorithm).
  const key = createHash('md5').update([request.id, REALM, password].join(':')).digest();
  const sign = (data) => createHmac('sha1', key).update(data).digest();
  if (!timingSafeEqual(request.mac, sign(request.signed))) return;
  const denied = response(request.header, 0x0113, attribute(ERROR, [0, 0, 4, 3]));
  denied.writeUInt16BE(denied.length + 4, 2);
  return Buffer.concat([denied, attribute(INTEGRITY, sign(denied))]);
}

// dgram supplies a numeric peer address. Expand compressed IPv6 including IPv4-mapped addresses.
function addressBytes(address) {
  if (!address.includes(':')) return Buffer.from(address.split('.').map(Number));
  const ip = address.split('%')[0].replace(/\d+\.\d+\.\d+\.\d+$/, (v4) => {
    const b = addressBytes(v4);
    return b.readUInt16BE().toString(16) + ':' + b.readUInt16BE(2).toString(16);
  });
  const [left, right] = ip.split('::').map((s) => (s ? s.split(':') : []));
  const bytes = Buffer.alloc(16);
  left.forEach((v, i) => bytes.writeUInt16BE(parseInt(v, 16), i * 2));
  right?.forEach((v, i) => bytes.writeUInt16BE(parseInt(v, 16), 16 - (right.length - i) * 2));
  return bytes;
}

export function bindingReply(header, { address, port }) {
  const ip = addressBytes(address);
  const mapped = Buffer.alloc(4 + ip.length);
  mapped[1] = ip.length === 4 ? 1 : 2;
  mapped.writeUInt16BE(port ^ (COOKIE >>> 16), 2);
  for (let i = 0; i < ip.length; i++) mapped[4 + i] = ip[i] ^ header[4 + i];
  return response(header, 0x0101, attribute(0x0020, mapped));
}
