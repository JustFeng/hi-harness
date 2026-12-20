import type { LiveAudio, LiveService } from '@hi-harness/client-sdk/live-voice';
import type { JsonValue } from '@hi-harness/contracts';
import { fromBase64Url, toBase64Url } from '@hi-harness/secure-transport/client';
import type { ChatClientInstance } from '../../session/chat-coordinator';

export interface VoiceModule {
  uuid(): string;
  permission(): Promise<boolean>;
  open(id: string): Promise<void>;
  read(id: string): Promise<{ pcm: string; playing: boolean }>;
  play(id: string, pcm: string): Promise<void>;
  interrupt(id: string): Promise<void>;
  close(id: string): Promise<void>;
}

export function voiceModule() {
  return globalThis.expo?.modules?.HhLiveVoice as VoiceModule | undefined;
}

type VoiceClient = Pick<ChatClientInstance, 'pluginRequest'>;
export async function liveAvailable(client: VoiceClient) {
  const result = await client.pluginRequest('openai-live', 'GET', '/capabilities');
  return Boolean(
    result && typeof result === 'object' && 'live' in result && result.live === 'ready',
  );
}

export function voiceService(
  client: VoiceClient,
  native: VoiceModule,
  locale: string,
): LiveService {
  return {
    newId: () => native.uuid(),
    locale: () => locale,
    request<T>(path: string, body: JsonValue) {
      return client.pluginRequest('openai-live', 'POST', path, body) as Promise<T>;
    },
  };
}

export class MicrophoneDenied extends Error {}

export function voiceAudio(native: VoiceModule): LiveAudio {
  const id = native.uuid();
  const close = () => void native.close(id).catch(() => console.warn('Voice audio cleanup failed'));
  return {
    async open(signal) {
      if (!(await native.permission())) throw new MicrophoneDenied();
      if (!signal.aborted) await native.open(id);
    },
    async read() {
      const { pcm, playing } = await native.read(id);
      const bytes = pcm
        ? fromBase64Url(pcm.replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_'))
        : new Uint8Array();
      return { bytes, playing, output: playing ? 0.04 : 0 };
    },
    encode(bytes) {
      const raw = toBase64Url(bytes).replaceAll('-', '+').replaceAll('_', '/');
      return raw.padEnd(Math.ceil(raw.length / 4) * 4, '=');
    },
    play: (pcm) => native.play(id, pcm),
    interrupt: () => void native.interrupt(id).catch(close),
    close,
  };
}
