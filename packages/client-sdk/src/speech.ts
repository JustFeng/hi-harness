import type { JsonValue } from '@hi-harness/contracts';
import type { createChatClient } from './chat.js';

export type SpeechClient = Pick<ReturnType<typeof createChatClient>, 'pluginRequest'>;
type Input = { sampleRate: 16000 | 24000; realtime: boolean; model?: string };
type Output = { model?: string };

function object(value: JsonValue) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid speech response');
  return value as Record<string, JsonValue>;
}

// Desktop-native providers cannot run on a remote Runtime. Never query settings
// (which include provider URLs) or silently route a recording to another service.
export async function speechInput(client: SpeechClient): Promise<Input> {
  const c = object(await client.pluginRequest('openai-asr', 'GET', '/capabilities'));
  if (c.device || c.dictation !== true || (c.sampleRate !== 16000 && c.sampleRate !== 24000))
    throw new Error('Runtime dictation unavailable');
  return {
    sampleRate: c.sampleRate,
    realtime: c.realtime === true,
    ...(typeof c.model === 'string' && { model: c.model }),
  };
}

export async function speechOutput(client: SpeechClient): Promise<Output> {
  const c = object(await client.pluginRequest('openai-tts', 'GET', '/capabilities'));
  if (c.device || c.available !== true) throw new Error('Runtime speech unavailable');
  return typeof c.model === 'string' ? { model: c.model } : {};
}

export function startRuntimeDictation(
  client: SpeechClient,
  input: Input,
  locale: string,
  partial: (text: string) => void,
  failed: () => void,
) {
  const post = (action: string, body: JsonValue) =>
    client.pluginRequest('openai-asr', 'POST', '/capture/' + action, body);
  let id = '',
    sequence = 0,
    pending = 0,
    closed = false,
    finishing = false;
  function cancel() {
    closed = true;
    if (id) {
      // A disconnected transport may already be gone. The plugin expires abandoned IDs.
      void post('cancel', { id }).catch(() => {});
      id = '';
    }
  }
  function fail() {
    if (closed) return;
    cancel();
    failed();
  }
  // Record immediately while the Runtime opens its stream. Serialize even the
  // final short buffer behind start, and release an ID that arrives after cancel.
  let tail = post('start', { mode: input.realtime ? 'realtime' : 'dictation', locale })
    .then((value) => {
      const reply = object(value);
      if (typeof reply.id !== 'string' || !reply.id) throw new Error('Missing capture ID');
      id = reply.id;
      if (closed) return cancel();
      if (reply.sampleRate !== input.sampleRate) throw new Error('Speech configuration changed');
    })
    .catch(fail);
  return {
    cancel,
    push(audio: string) {
      if (closed || finishing || !audio) return;
      pending += audio.length;
      if (pending > ((input.sampleRate * 2 * 4) / 3) * 15 || audio.length > 96000) return fail();
      tail = tail
        .then(async () => {
          if (closed) return;
          const { text } = object(await post('push', { id, sequence: sequence++, audio }));
          pending -= audio.length;
          if (!closed && typeof text === 'string' && text) partial(text);
        })
        .catch(fail);
    },
    async finish() {
      if (closed || finishing) return;
      finishing = true;
      await tail;
      if (closed) return;
      try {
        const { text } = object(await post('finish', { id }));
        if (closed) return;
        if (typeof text !== 'string') throw new Error('Invalid transcript');
        closed = true;
        id = '';
        return text;
      } catch {
        fail();
        return;
      }
    },
  };
}

// Both the Runtime and Android limit a single synthesis request. Split long
// answers at sentence boundaries when possible and never split a surrogate pair.
export function* speechSegments(text: string) {
  let remaining = text.trim();
  while (remaining.length > 3900) {
    const prefix = remaining.slice(0, 3900);
    let end =
      Math.max(...['。', '！', '？', '. ', '\n', ' '].map((s) => prefix.lastIndexOf(s))) + 1;
    if (end < 1950) end = /[\uD800-\uDBFF]$/.test(prefix) ? 3899 : 3900;
    yield remaining.slice(0, end);
    remaining = remaining.slice(end).trimStart();
  }
  if (remaining) yield remaining;
}

export async function runtimeSpeechAudio(
  client: SpeechClient,
  id: string,
  text: string,
  signal: AbortSignal,
) {
  const post = (action: string, body: JsonValue) =>
    client.pluginRequest('openai-tts', 'POST', '/speech/' + action, body);
  function check() {
    if (signal.aborted) throw new Error('Speech cancelled');
  }
  const cancel = () => {
    void post('cancel', { id }).catch(() => {});
  };
  check();
  signal.addEventListener('abort', cancel);
  try {
    const start = object(await post('start', { id, text }));
    const { bytes } = start;
    if (
      start.id !== id ||
      typeof bytes !== 'number' ||
      !Number.isSafeInteger(bytes) ||
      bytes <= 0 ||
      bytes > 24 * 1024 * 1024
    )
      throw new Error('Invalid speech size');
    const parts: string[] = [];
    for (let offset = 0; offset < bytes; ) {
      check();
      const { audio, next, done } = object(await post('read', { id, offset }));
      check();
      // The plugin serves 48000-byte blocks, so only the last has base64 padding.
      const count = Math.min(48000, bytes - offset);
      if (
        typeof audio !== 'string' ||
        audio.length !== Math.ceil(count / 3) * 4 ||
        next !== offset + count ||
        done !== (next === bytes)
      )
        throw new Error('Invalid speech block');
      parts.push(audio);
      offset = next;
    }
    return parts.join('');
  } catch (error) {
    // Also covers a start request that overtook an earlier cancellation.
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
