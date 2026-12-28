import { useEffect, useRef, useState } from 'react';
import {
  runtimeSpeechAudio,
  speechInput,
  speechOutput,
  speechSegments,
  startRuntimeDictation,
  type SpeechClient,
} from '@hi-harness/client-sdk';
import processorUrl from './speech-capture.js?url&no-inline';
import { useCopy } from './ui/index';

interface Recognition {
  lang: string;
  processLocally: boolean;
  interimResults: boolean;
  onresult: (event: { results: SpeechRecognitionResultList }) => void;
  onerror: () => void;
  onend: () => void;
  start(): void;
  stop(): void;
  abort(): void;
}

type Operation = {
  controller: AbortController;
  finish?: () => void;
};
type Source = SpeechClient | null | undefined;

// A browser without explicit on-device recognition must not send audio to
// its default online recognizer when the user selects this device.
function recognize(locale: string, op: Operation, partial: (text: string) => void) {
  const host = window as Window & {
    SpeechRecognition?: new () => Recognition;
    webkitSpeechRecognition?: new () => Recognition;
  };
  const Engine = host.SpeechRecognition ?? host.webkitSpeechRecognition;
  if (!Engine) throw new Error('No speech service');
  const recognizer = new Engine();
  if (!('processLocally' in recognizer)) throw new Error('No on-device recognition');
  recognizer.processLocally = true;
  recognizer.lang = locale;
  recognizer.interimResults = true;
  return new Promise<string>((resolve, reject) => {
    let final = '';
    recognizer.onresult = ({ results }) => {
      const items = Array.from(results);
      final = items
        .filter((result) => result.isFinal)
        .map((result) => result[0]?.transcript)
        .join('');
      partial(items.map((result) => result[0]?.transcript).join(''));
    };
    recognizer.onerror = () => reject(new Error('Recognition failed'));
    recognizer.onend = () => resolve(final);
    op.finish = () => recognizer.stop();
    op.controller.signal.addEventListener('abort', () => recognizer.abort());
    recognizer.start();
  });
}

async function record(
  client: SpeechClient,
  locale: string,
  op: Operation,
  partial: (text: string) => void,
) {
  const signal = op.controller.signal;
  const input = await speechInput(client);
  if (signal.aborted) return;
  const media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
  let context: AudioContext | undefined;
  let processor: AudioWorkletNode | undefined;
  let drain: ReturnType<typeof setTimeout> | undefined;
  function release() {
    if (processor) {
      clearTimeout(drain);
      processor.port.close();
      processor.disconnect();
      processor = undefined;
    }
    media.getTracks().forEach((track) => track.stop());
    void context?.close();
    context = undefined;
  }
  try {
    if (signal.aborted) return;
    context = new AudioContext({ sampleRate: input.sampleRate });
    signal.addEventListener('abort', release);
    await Promise.all([context.resume(), context.audioWorklet.addModule(processorUrl)]);
    if (signal.aborted) return;
    const source = context.createMediaStreamSource(media);
    processor = new AudioWorkletNode(context, 'speech-capture');
    const mic = processor;
    return await new Promise<string | undefined>((resolve, reject) => {
      const fail = () => reject(new Error('Recording interrupted'));
      const capture = startRuntimeDictation(client, input, locale, partial, fail);
      const cancel = () => {
        capture.cancel();
        resolve(undefined);
      };
      signal.addEventListener('abort', cancel);
      for (const track of media.getAudioTracks()) track.onended = fail;
      mic.onprocessorerror = fail;
      mic.port.onmessage = (event: MessageEvent<ArrayBuffer | null>) => {
        if (event.data === null) {
          release();
          void capture.finish().then(resolve, reject);
          return;
        }
        capture.push(btoa(String.fromCharCode(...new Uint8Array(event.data))));
      };
      source.connect(mic);
      mic.connect(source.context.destination);
      op.finish = () => {
        source.disconnect();
        media.getTracks().forEach((track) => track.stop());
        drain = setTimeout(fail, 2000);
        mic.port.postMessage('finish');
      };
    });
  } finally {
    release();
  }
}

async function read(runtime: Source, locale: string, text: string, signal: AbortSignal) {
  if (runtime === null) throw new Error('Disconnected');
  if (runtime) {
    const context = new AudioContext();
    const close = () => {
      if (context.state !== 'closed') void context.close();
    };
    signal.addEventListener('abort', close);
    try {
      await context.resume();
      await speechOutput(runtime);
      for (const part of speechSegments(text)) {
        if (signal.aborted) return;
        const data = await runtimeSpeechAudio(runtime, crypto.randomUUID(), part, signal);
        const clip = context.createBufferSource();
        clip.buffer = await context.decodeAudioData(
          Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer,
        );
        if (signal.aborted) return;
        clip.connect(context.destination);
        await new Promise<void>((resolve) => {
          const stop = () => {
            clip.stop();
            resolve();
          };
          signal.addEventListener('abort', stop);
          clip.onended = () => {
            signal.removeEventListener('abort', stop);
            resolve();
          };
          clip.start();
        });
      }
    } finally {
      signal.removeEventListener('abort', close);
      close();
    }
  } else {
    const voice = speechSynthesis
      .getVoices()
      .find((v) => v.localService && v.lang.startsWith(locale.slice(0, 2)));
    if (!voice) throw new Error('Missing local voice');
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = locale;
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => {
        speechSynthesis.cancel();
        resolve();
      });
      utterance.onend = () => resolve();
      utterance.onerror = () => reject(new Error('Speech failed'));
      speechSynthesis.speak(utterance);
    });
  }
}

export function useSpeech(runtime: Source, commit: (text: string) => void) {
  const t = useCopy();
  const locale = t('zh-CN', 'en-US');
  const active = useRef<Operation | null>(null);
  const [phase, setPhase] = useState<'listening' | 'finishing'>();
  const [playing, setPlaying] = useState<string>();
  const [partial, setPartial] = useState('');
  const [error, setError] = useState('');
  function cancel() {
    const current = active.current;
    active.current = null;
    current?.controller.abort();
    setPlaying(undefined);
    setPhase(undefined);
    setPartial('');
  }
  useEffect(() => {
    const hide = () => {
      if (document.hidden) cancel();
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      cancel();
    };
  }, [runtime, locale]);
  function begin() {
    cancel();
    setError('');
    const op: Operation = { controller: new AbortController() };
    active.current = op;
    return op;
  }
  async function toggle(id: string, text: string) {
    if (playing === id) return cancel();
    const op = begin();
    setPlaying(id);
    try {
      await read(runtime, locale, text, op.controller.signal);
    } catch {
      if (active.current === op)
        setError(
          runtime === undefined
            ? t(
                '本机朗读不可用，请检查本机语音或切换到 Runtime。',
                'Check installed voices or switch to Runtime speech.',
              )
            : t(
                'Runtime 朗读不可用，请重连或切到本机。',
                'Runtime playback unavailable. Reconnect or switch to this device.',
              ),
        );
    } finally {
      if (active.current === op) cancel();
    }
  }
  async function dictate() {
    if (phase) {
      if (phase === 'finishing' || !active.current?.finish) return cancel();
      setPhase('finishing');
      active.current.finish();
      return;
    }
    const op = begin();
    setPhase('listening');
    const timeout = setTimeout(() => {
      if (active.current === op) cancel();
    }, 295000);
    try {
      if (runtime === null) throw new Error('Disconnected');
      const update = (text: string) => {
        if (active.current === op) setPartial(text);
      };
      const spoken = await (runtime
        ? record(runtime, locale, op, update)
        : recognize(locale, op, update));
      if (active.current !== op) return;
      if (spoken?.trim()) commit(spoken.trim());
      else setError(t('没有检测到语音。', 'No speech detected.'));
    } catch {
      if (active.current === op)
        setError(
          runtime === undefined
            ? t(
                '本机听写不可用，请检查浏览器离线语音和麦克风权限，或切换到 Runtime。',
                'Check offline recognition and microphone access or switch to Runtime speech.',
              )
            : t(
                'Runtime 听写不可用，请检查连接和麦克风权限，或切到本机。',
                'Check the Runtime connection and microphone access or switch to this device.',
              ),
        );
    } finally {
      clearTimeout(timeout);
      if (active.current === op) cancel();
    }
  }
  return { phase, partial, error, playing, toggle, dictate, cancel };
}
