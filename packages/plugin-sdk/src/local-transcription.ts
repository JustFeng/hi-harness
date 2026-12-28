import { ApplicationError } from '@hi-harness/contracts';
import type { SpeechConnection, TranscriptionStream } from './speech-protocol.js';

// One response per chunk provides backpressure and a bounded partial transcript.
export async function openLocalStream(
  config: SpeechConnection,
  signal: AbortSignal,
): Promise<TranscriptionStream> {
  let id = '',
    text = '',
    sequence = 0,
    closed = false;
  const fail = () => new ApplicationError('unavailable', 'Local transcription unavailable');
  async function send(action: string, pcm?: Buffer) {
    const timeout = AbortSignal.timeout(action === 'cancel' ? 3000 : 45000);
    const response = await fetch(config.baseUrl + '/audio/transcriptions/stream', {
      method: 'POST',
      redirect: 'error',
      signal: action === 'cancel' ? timeout : AbortSignal.any([signal, timeout]),
      headers: {
        ...config.headers,
        'content-type': pcm ? 'application/octet-stream' : 'application/json',
        'x-speech-action': action,
        'x-speech-id': id,
        'x-speech-sequence': String(sequence),
      },
      body: pcm ? new Uint8Array(pcm) : JSON.stringify({ model: config.model }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw fail();
    }
    return (await response.json()) as { id?: string; text?: string };
  }
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', close);
    // The server also expires abandoned streams when a client disconnects.
    void send('cancel').catch(() => {});
  }
  const started = await send('start');
  if (!started.id) throw fail();
  id = started.id;
  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) {
    close();
    throw fail();
  }
  return {
    async push(pcm) {
      if (closed) throw fail();
      const reply = await send('push', pcm);
      if (typeof reply.text !== 'string') throw fail();
      sequence++;
      text = reply.text;
    },
    text: () => text,
    async finish() {
      const reply = await send('finish');
      if (typeof reply.text !== 'string') throw fail();
      signal.removeEventListener('abort', close);
      closed = true;
      return reply.text;
    },
    close,
  };
}
