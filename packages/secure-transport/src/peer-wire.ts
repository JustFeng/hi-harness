import type { Frame } from './crypto.js';
import type { SecureHost } from './server.js';
import type { StreamHandlers, WireChannel } from './wire-channel.js';

// Ordered JSON fragments keep large encrypted attachments within SCTP message limits.
const maxBytes = 40 * 1024 * 1024;
const chunkSize = 12 * 1024;
type Packet =
  | { type: 'rpc'; id: number; frame: Frame }
  | { type: 'result'; id: number; status: number; frame: Frame }
  | { type: 'stream'; id: number; frame: Frame }
  | { type: 'close'; id: number };

export function peerWire(
  dc: RTCDataChannel,
  fail: () => void,
  host?: { secureHost: SecureHost; deviceId: string },
  quality?: { peerEcho(id: number): void; activity?(): void },
): WireChannel & {
  readonly open: boolean;
  exchange(frame: Frame, signal: AbortSignal, readOnly: boolean): Promise<Frame>;
  retire(): void;
  close(): void;
} {
  let closed = false;
  let retiring = false;
  let serial = 0;
  let serving = 0;
  const pending = new Map<number, (result?: Extract<Packet, { type: 'result' }>) => void>();
  const reads = new Set<number>();
  const receivers = new Map<number, StreamHandlers>();
  const streams = new Map<number, ReturnType<SecureHost['attachSyncStream']>>();
  const queue: { text: string; rpcId?: number }[] = [];
  let queued = 0;
  let offset = 0;
  let drain: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    drain = undefined;
    try {
      // Native bridges can report bufferedAmount late. Yield after about 48 KiB
      // to limit how long attachment data can delay path probes.
      for (let n = 0; !closed && queue.length && n < 4; n++) {
        if (dc.readyState !== 'open') return fail();
        if (dc.bufferedAmount > 512 * 1024) break;
        const { text } = queue[0]!;
        const part = text.slice(offset, offset + chunkSize);
        offset += part.length;
        const last = offset === text.length;
        dc.send((last ? '.' : '+') + part);
        if (last) {
          queue.shift();
          queued -= text.length;
          offset = 0;
        }
      }
      if (!closed && queue.length)
        drain = setTimeout(flush, dc.bufferedAmount > 512 * 1024 ? 10 : 0);
    } catch {
      fail();
    }
  }
  function send(packet: Packet) {
    if (closed) return;
    const text = JSON.stringify(packet);
    queued += text.length;
    if (queued > maxBytes || queue.length >= 1024) return fail();
    queue.push(packet.type === 'rpc' ? { text, rpcId: packet.id } : { text });
    if (!drain) flush();
  }
  async function receive(packet: Packet) {
    const { id } = packet;
    if (!Number.isSafeInteger(id) || id < 1) return fail();
    if (!host) {
      if (packet.type === 'result') pending.get(id)?.(packet);
      else if (packet.type === 'stream') receivers.get(id)?.onFrame(packet.frame);
      else if (packet.type === 'close') {
        const receiver = receivers.get(id);
        receivers.delete(id);
        receiver?.onClose();
      } else fail();
      return;
    }
    if (packet.type === 'rpc') {
      const { frame } = packet;
      if (frame.type !== 'rpc_req' || frame.deviceId !== host.deviceId || serving >= 64)
        return fail();
      serving++;
      try {
        const result = await host.secureHost.handleRpcEnvelope(frame);
        send({ type: 'result', id, status: result.status, frame: result.body as Frame });
      } finally {
        serving--;
      }
    } else if (packet.type === 'close') {
      streams.get(id)?.close();
    } else if (packet.type === 'stream') {
      const { frame } = packet;
      let stream = streams.get(id);
      if (!stream) {
        if (frame.type !== 'client_hello' || frame.deviceId !== host.deviceId || streams.size >= 32)
          return fail();
        stream = host.secureHost.attachSyncStream({
          send: (value) => send({ type: 'stream', id, frame: value }),
          close() {
            streams.delete(id);
            send({ type: 'close', id });
          },
        });
        streams.set(id, stream);
      }
      await stream.onFrame(frame);
    } else fail();
  }
  const parts: string[] = [];
  let size = 0;
  dc.onmessage = ({ data }) => {
    if (closed) return;
    // Echoes may be interleaved with fragments of a large message.
    if (quality && typeof data === 'string' && /^\?[1-9]\d{0,9}$/.test(data))
      return quality.peerEcho(Number(data.slice(1)));
    if (
      typeof data !== 'string' ||
      data.length < 2 ||
      data.length > chunkSize + 1 ||
      (data[0] !== '.' && data[0] !== '+') ||
      (size += data.length - 1) > maxBytes ||
      parts.length >= Math.ceil(maxBytes / chunkSize)
    )
      return fail();
    parts.push(data.slice(1));
    if (data[0] !== '.') return;
    try {
      quality?.activity?.();
      const packet = JSON.parse(parts.join(''));
      parts.length = size = 0;
      void receive(packet).catch(fail);
    } catch {
      fail();
    }
  };
  return {
    kind: 'hub_peer',
    get open() {
      return !closed && dc.readyState === 'open';
    },
    retire() {
      // GETs can use the existing single retry. Keep the wire alive only for
      // writes that still need a response, bounded by their original deadlines.
      retiring = true;
      for (const [id, receiver] of receivers) {
        receivers.delete(id);
        send({ type: 'close', id });
        receiver.onClose();
      }
      for (const id of reads) pending.get(id)?.();
      if (!pending.size) fail();
    },
    exchange(frame: Frame, signal?: AbortSignal, readOnly = false) {
      return new Promise<Frame>((resolve, reject) => {
        if (closed || retiring || signal?.aborted || pending.size >= 64)
          return reject(new Error('peer_unavailable'));
        quality?.activity?.();
        const id = ++serial;
        if (readOnly) reads.add(id);
        const abort = () => {
          pending.get(id)?.();
          const index = queue.findIndex((item) => item.rpcId === id);
          if (index < 0) return;
          // A partial packet cannot be skipped on an ordered stream. Discard that path
          // before another packet can complete the cancelled request.
          if (index === 0 && offset > 0) return fail();
          queued -= queue[index]!.text.length;
          queue.splice(index, 1);
        };
        const timer = setTimeout(fail, 60_000);
        pending.set(id, (result) => {
          signal?.removeEventListener('abort', abort);
          clearTimeout(timer);
          pending.delete(id);
          reads.delete(id);
          if (retiring && !closed && !pending.size) fail();
          if (!result) return reject(new Error(signal?.aborted ? 'Request aborted' : 'peer_lost'));
          if (result.status === 200) return resolve(result.frame);
          const code = (result.frame as { error?: string }).error ?? 'peer_error';
          reject(Object.assign(new Error(code), { status: result.status, code }));
        });
        signal?.addEventListener('abort', abort);
        send({ type: 'rpc', id, frame });
      });
    },
    openStream(handlers) {
      const id = ++serial;
      receivers.set(id, handlers);
      void Promise.resolve().then(() => {
        if (receivers.has(id)) handlers.onOpen();
      });
      return {
        send(frame) {
          if (receivers.has(id)) send({ type: 'stream', id, frame });
        },
        close() {
          if (receivers.delete(id)) send({ type: 'close', id });
        },
      };
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(drain);
      queue.length = parts.length = 0;
      for (const finish of pending.values()) finish();
      for (const stream of streams.values()) stream.close();
      for (const receiver of [...receivers.values()]) receiver.onClose();
      receivers.clear();
      dc.onmessage = null;
    },
  };
}
