import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { isModel, outputModel, type Model } from './catalog.js';

export interface SpeechStream {
  push(pcm: Buffer): Promise<string>;
  finish(): Promise<string>;
  close(): void;
}
export interface SpeechBackend {
  transcribe(model: Model, file: Buffer, signal: AbortSignal): Promise<string>;
  synthesize(model: Model, text: string, signal: AbortSignal): Promise<Buffer>;
  stream(): Promise<SpeechStream>;
}

class InvalidRequest extends Error {
  constructor(readonly status = 400) {
    super();
  }
}
async function read(request: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new InvalidRequest(413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function json(request: IncomingMessage) {
  try {
    const body = JSON.parse((await read(request, 32000)).toString());
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InvalidRequest();
    return body as Record<string, unknown>;
  } catch (error) {
    throw error instanceof InvalidRequest ? error : new InvalidRequest();
  }
}
async function multipart(request: IncomingMessage) {
  const type = request.headers['content-type'];
  if (!type?.startsWith('multipart/form-data;')) throw new InvalidRequest();
  const bytes = await read(request, 25_100_000);
  const form = await new Response(new Uint8Array(bytes), { headers: { 'content-type': type } })
    .formData()
    .catch(() => {
      throw new InvalidRequest();
    });
  const model = form.get('model'),
    file = form.get('file');
  if (
    !isModel(model) ||
    outputModel(model) ||
    !file ||
    typeof file === 'string' ||
    !file.size ||
    file.size > 25_000_000
  )
    throw new InvalidRequest();
  return { model, file: Buffer.from(await file.arrayBuffer()) };
}

export async function serveSpeech(backend: SpeechBackend, token: string) {
  const expected = Buffer.from('Bearer ' + token);
  const controller = new AbortController();
  const streams = new Map<
    string,
    { stream: SpeechStream; timer: NodeJS.Timeout; busy: boolean; bytes: number; sequence: number }
  >();
  const closeStream = (id: string) => {
    const entry = streams.get(id);
    if (!entry) return;
    streams.delete(id);
    clearTimeout(entry.timer);
    entry.stream.close();
  };
  let active = 0;
  const jobs = new Set<Promise<void>>();
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const send = (value: unknown, status = 200) => {
      if (res.destroyed) return;
      res.writeHead(status, {
        'content-type': Buffer.isBuffer(value) ? 'audio/wav' : 'application/json',
        'cache-control': 'no-store',
      });
      res.end(Buffer.isBuffer(value) ? value : JSON.stringify(value));
    };
    const provided = Buffer.from(req.headers.authorization ?? '');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected))
      return send({ error: 'unauthorized' }, 401);
    if (req.method === 'GET' && req.url === '/healthz') return send({ status: 'ok' });
    if (req.method !== 'POST') return send({ error: 'not_found' }, 404);
    if (active >= 8) return send({ error: 'busy' }, 429);
    active++;
    const abort = new AbortController();
    const signal = AbortSignal.any([controller.signal, abort.signal, AbortSignal.timeout(160000)]);
    res.once('close', () => abort.abort());
    try {
      if (req.url === '/v1/audio/transcriptions') {
        const { model, file } = await multipart(req);
        return send({ text: await backend.transcribe(model, file, signal) });
      }
      if (req.url === '/v1/audio/speech') {
        const { model, input, response_format } = await json(req);
        if (
          !isModel(model) ||
          !outputModel(model) ||
          typeof input !== 'string' ||
          !input.trim() ||
          input.includes('\0') ||
          input.length > 4096 ||
          (response_format !== undefined && response_format !== 'wav')
        )
          throw new InvalidRequest();
        return send(await backend.synthesize(model, input, signal));
      }
      if (req.url === '/v1/audio/transcriptions/stream') {
        const action = req.headers['x-speech-action'];
        if (action === 'start') {
          if (streams.size + active > 8) throw new InvalidRequest(429);
          if ((await json(req)).model !== 'zipformer') throw new InvalidRequest();
          const stream = await backend.stream();
          if (signal.aborted) {
            stream.close();
            return;
          }
          const id = randomUUID();
          streams.set(id, {
            stream,
            timer: setTimeout(() => closeStream(id), 45000),
            busy: false,
            bytes: 0,
            sequence: 0,
          });
          return send({ id });
        }
        const id = req.headers['x-speech-id'];
        const session = typeof id === 'string' ? streams.get(id) : undefined;
        if (!session || typeof id !== 'string') throw new InvalidRequest(404);
        if (action === 'cancel') {
          closeStream(id);
          return send({});
        }
        if (session.busy) throw new InvalidRequest(409);
        session.busy = true;
        session.timer.refresh();
        const stop = () => closeStream(id);
        signal.addEventListener('abort', stop, { once: true });
        try {
          if (action === 'finish') {
            const text = await session.stream.finish();
            closeStream(id);
            return send({ text });
          }
          if (action !== 'push' || req.headers['x-speech-sequence'] !== String(session.sequence++))
            throw new InvalidRequest(409);
          const pcm = await read(req, 72000);
          session.bytes += pcm.length;
          if (!pcm.length || pcm.length % 2 || session.bytes > 9600000) throw new InvalidRequest();
          return send({ text: await session.stream.push(pcm) });
        } catch (error) {
          closeStream(id);
          throw error;
        } finally {
          session.busy = false;
          signal.removeEventListener('abort', stop);
        }
      }
      return send({ error: 'not_found' }, 404);
    } catch (error) {
      send(
        { error: 'speech_request_failed' },
        error instanceof InvalidRequest ? error.status : 503,
      );
    } finally {
      active--;
    }
  }
  const server = createServer({ requestTimeout: 30000, headersTimeout: 10000 }, (req, res) => {
    const job = handle(req, res)
      .catch(() => res.destroy())
      .then(() => {
        jobs.delete(job);
      });
    jobs.add(job);
  });
  server.maxConnections = 24;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Speech listener unavailable');
  return {
    port: address.port,
    async close() {
      controller.abort();
      for (const id of streams.keys()) closeStream(id);
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await Promise.allSettled([...jobs, closed]);
    },
  };
}
